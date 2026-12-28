// Action Bar - node-group slots (the evolved StarCraft-style control groups).
//
// Behavior under test:
//   - Cmd+# saves the current node-graph selection (nodes + connections +
//     strokes) into a slot as a node group. Empty selection is a no-op.
//   - # alone recalls the slot. If the current selection already matches the
//     slot's live contents, calls zoomToFit (frames the selection).
//   - Slot index 0..9 maps to keys "1".."9","0" (WoW order), so Cmd+1 -> slot
//     0 and Cmd+0 -> slot 9.
//   - Stale ids in stored slots are filtered out lazily on recall.
//   - Persistence to .mage is a round-trip via DocumentWorkspace.actionBar.

import React from "react"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, pressKey, primaryModifier, primaryKeyFlag, pointerSequence } from "./framework"
import {
    NodeGraphWithProviders,
    getNodeGraphDebugState,
    getSelectionGroupsState,
    getActionBarState,
    selectNode,
    selectNodes,
    clearSelection,
    boxSelect,
} from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"
import type { PenStroke } from "../src/graph-model"
import { useActionBar } from "../src/node-graph/hooks"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import { createDocument, openDocument, openDocumentForEdit, hasArchive } from "../src/document"
import { getFS, hasNativeFS } from "../src/fs"

// Test fixtures

function createGraph(): Graph {
    return {
        nodes: [
            {
                id: "node-a",
                type: "noise",
                x: 50,
                y: 50,
                width: 160,
                height: 80,
                label: "Node A",
                inputs: [],
                outputs: [{ id: "out", name: "Output", type: "image" }],
            },
            {
                id: "node-b",
                type: "filter",
                x: 300,
                y: 50,
                width: 160,
                height: 80,
                label: "Node B",
                inputs: [{ id: "in", name: "Input", type: "image" }],
                outputs: [{ id: "out", name: "Output", type: "image" }],
            },
            {
                id: "node-c",
                type: "export",
                x: 550,
                y: 50,
                width: 160,
                height: 80,
                label: "Node C",
                inputs: [{ id: "in", name: "Input", type: "any" }],
                outputs: [],
            },
        ],
        connections: [
            { id: "conn-ab", fromNodeId: "node-a", fromPortId: "out", toNodeId: "node-b", toPortId: "in" },
            { id: "conn-bc", fromNodeId: "node-b", fromPortId: "out", toNodeId: "node-c", toPortId: "in" },
        ],
    }
}

const CMD = primaryModifier()
const DIGIT_CODES = ["Digit0", "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9"]

function pressDigit(slot: number, withCmd: boolean): void {
    magerie.injectKey(String(slot), DIGIT_CODES[slot]!, withCmd ? { modifiers: CMD } : undefined)
    flushAll()
}

// In-memory shortcut behavior

describe("selection groups - assign / recall via shortcuts", () => {
    test("Cmd+1 saves current selection; pressing 1 restores it", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        selectNodes(["node-a", "node-b"])

        let state = getNodeGraphDebugState()
        expect(state.selectedNodeIds.sort()).toEqual(["node-a", "node-b"])

        pressDigit(1, true)

        const groups = getSelectionGroupsState()
        expect(groups[1]).not.toBeNull()
        expect(groups[1]!.nodeIds.sort()).toEqual(["node-a", "node-b"])
        expect(groups[1]!.connectionIds).toEqual([])

        clearSelection()
        state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toEqual([])

        pressDigit(1, false)

        state = getNodeGraphDebugState()
        expect(state.selectedNodeIds.sort()).toEqual(["node-a", "node-b"])
    })

    test("Cmd+1 with empty selection is a no-op (group stays unset)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        clearSelection()
        pressDigit(1, true)

        const groups = getSelectionGroupsState()
        expect(groups[1] ?? null).toBeNull()
    })

    test("pressing 1 when slot 1 is empty leaves selection unchanged", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        selectNode("node-c")
        const before = getNodeGraphDebugState().selectedNodeIds

        pressDigit(1, false)

        const after = getNodeGraphDebugState().selectedNodeIds
        expect(after).toEqual(before)
    })

    test("Cmd+2 and Cmd+3 store independent groups", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        selectNode("node-a")
        pressDigit(2, true)

        selectNodes(["node-b", "node-c"])
        pressDigit(3, true)

        const groups = getSelectionGroupsState()
        expect(groups[2]!.nodeIds).toEqual(["node-a"])
        expect(groups[3]!.nodeIds.sort()).toEqual(["node-b", "node-c"])

        clearSelection()
        pressDigit(2, false)
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["node-a"])

        pressDigit(3, false)
        expect(getNodeGraphDebugState().selectedNodeIds.sort()).toEqual(["node-b", "node-c"])
    })

    test("slot 0 works (Cmd+0 / 0)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        selectNode("node-c")
        pressDigit(0, true)

        const groups = getSelectionGroupsState()
        expect(groups[0]!.nodeIds).toEqual(["node-c"])

        clearSelection()
        pressDigit(0, false)
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["node-c"])
    })

    test("Cmd+1 overwrites an existing group", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        selectNode("node-a")
        pressDigit(1, true)
        expect(getSelectionGroupsState()[1]!.nodeIds).toEqual(["node-a"])

        selectNodes(["node-b", "node-c"])
        pressDigit(1, true)
        expect(getSelectionGroupsState()[1]!.nodeIds.sort()).toEqual(["node-b", "node-c"])
    })
})

// Frame-on-repeat-press behavior

describe("selection groups - second press frames", () => {
    test("press 1 → 1: viewport changes on the second press, not the first", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        // Save group 1
        selectNodes(["node-a", "node-b"])
        pressDigit(1, true)

        const viewportBeforeRecall = getNodeGraphDebugState().viewport

        // Clear, then recall — selection updates, viewport should NOT have moved
        clearSelection()
        pressDigit(1, false)

        const viewportAfterRecall = getNodeGraphDebugState().viewport
        expect(viewportAfterRecall.x).toBe(viewportBeforeRecall.x)
        expect(viewportAfterRecall.y).toBe(viewportBeforeRecall.y)

        // Selection now matches group 1; pressing 1 again should frame
        pressDigit(1, false)

        const viewportAfterFrame = getNodeGraphDebugState().viewport
        const moved =
            viewportAfterFrame.x !== viewportAfterRecall.x ||
            viewportAfterFrame.y !== viewportAfterRecall.y ||
            viewportAfterFrame.scale !== viewportAfterRecall.scale
        expect(moved).toBe(true)
    })

})

// Order-independence of the same-selection check is verified by `liveNodeGroup`
// returning a node group that the recall handler compares via `Set.has`, not
// array equality. The behavior is exercised by the "press 1 -> 1" frame test
// above (re-selection by recall produces a Set equal to the stored ids
// regardless of insertion order).

// Subgraph: no gate (Phase 1 step 2)
// The old subgraph guard is gone: the Action Bar is per-graph, so assign/recall
// work the same in a subgraph as at the root (NodeGraph operates on whichever
// graph it renders; the App seeds + routes each level's bar). Per-graph
// isolation across navigation is covered by `commitFramesWithActionBars`
// indexing + the subgraph sidecar round-trip in graph-container.test.tsx.

// Global digits: recall works in any tool mode (#256 Phase 2B)
// The old paint-mode recall guard is gone — bare digits are claimed globally.
// In brush mode a node-group recall still selects + switches to the Pointer
// tool; a color slot recolors the active brush (see color-slot block below).

describe("selection groups - recall in paint mode (global digits)", () => {
    // A paint tool stands a node's body down (#912): with the Brush on, a node
    // is selected by its title pill, as an Image node always was.
    const selectByPill = (nodeId: string, cmd = false) => {
        magerie.injectClickOnElement(`node-title-pill-${nodeId}`, cmd ? primaryKeyFlag() : {})
        flushAll()
    }

    test("node-group recall fires in brush mode and switches to the Pointer tool", () => {
        let activatePointerCalls = 0
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                toolMode="brush"
                onActivatePointerTool={() => { activatePointerCalls++ }}
            />,
        )
        magerie.flushLayout()

        // Assign a group (Cmd+# is always on), then narrow the selection so the
        // recall has to re-select rather than frame.
        selectByPill("node-a")
        selectByPill("node-b", true)
        pressDigit(1, true)
        selectByPill("node-a")

        pressDigit(1, false)

        const sel = getNodeGraphDebugState().selectedNodeIds
        expect(sel).toContain("node-a")
        expect(sel).toContain("node-b")
        expect(activatePointerCalls).toBeGreaterThan(0)
    })

    test("Cmd+digit assign still works in brush mode", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} toolMode="brush" />)
        magerie.flushLayout()

        selectByPill("node-a")
        pressDigit(1, true)

        const groups = getSelectionGroupsState()
        expect(groups[1]).not.toBeNull()
        expect(groups[1]!.nodeIds).toEqual(["node-a"])
    })
})

// Color slot recall (#256 Phase 2B)
// Color slots can't be assigned by keyboard (they arrive via drag in Phase 2C),
// so the slot is seeded through initialActionBar. Recall dispatches to the App's
// onRecallColor, which sets the active paint tool's color.

describe("action bar - color slot recall", () => {
    test("recalling a color slot dispatches the stored color to onRecallColor", () => {
        let recalled: { r: number; g: number; b: number } | null = null
        const bar: ActionBarData = createEmptyActionBar()
        bar.slots[0] = { kind: "color", color: { r: 0.2, g: 0.4, b: 0.6 } }

        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                toolMode="brush"
                initialActionBar={bar}
                onRecallColor={(c) => { recalled = c }}
            />,
        )
        magerie.flushLayout()

        pressDigit(1, false)  // key "1" → slot index 0

        expect(recalled).not.toBeNull()
        expect(recalled).toEqual({ r: 0.2, g: 0.4, b: 0.6 })
    })

    test("a color slot does not change the node selection on recall", () => {
        const bar: ActionBarData = createEmptyActionBar()
        bar.slots[0] = { kind: "color", color: { r: 1, g: 1, b: 1 } }

        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={bar}
                onRecallColor={() => {}}
            />,
        )
        magerie.flushLayout()

        selectNode("node-a")
        const before = getNodeGraphDebugState().selectedNodeIds
        pressDigit(1, false)
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(before)
    })
})

// Lasso slots (#256 Phase 3)
// Cmd+# captures the live lasso when the Lasso tool is active; recall restores
// the world-space selection and switches to the Lasso tool. A lasso selection
// can't be assigned by keyboard from scratch, so the slot is seeded through
// initialActionBar and recalled to make it live (which also exercises recall).

describe("action bar - lasso slots", () => {
    function lassoBar(): ActionBarData {
        const bar = createEmptyActionBar()
        bar.slots[0] = {
            kind: "lasso",
            selection: { ops: [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }] }], version: 1 },
        }
        return bar
    }

    test("recalling a lasso slot switches to the Lasso tool", () => {
        let lassoCalls = 0
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                activeDesignTool="lasso"
                initialActionBar={lassoBar()}
                onActivateLassoTool={() => { lassoCalls++ }}
            />,
        )
        magerie.flushLayout()

        pressDigit(1, false)  // recall slot 0
        expect(lassoCalls).toBeGreaterThan(0)
    })

    test("Cmd+# stores a lasso slot when the Lasso tool is active", () => {
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                activeDesignTool="lasso"
                initialActionBar={lassoBar()}
                onActivateLassoTool={() => {}}
            />,
        )
        magerie.flushLayout()

        // Recall slot 0 to make a lasso selection live in this graph...
        pressDigit(1, false)
        // ...then Cmd+2: with the Lasso tool active + a live lasso, this stores a
        // lasso slot (not a node group) at slot index 1 (key "2").
        pressDigit(2, true)

        expect(getActionBarState().slots[1]?.kind).toBe("lasso")
    })

    test("Cmd+# still stores a node group when not in a lasso context", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        selectNodes(["node-a"])
        pressDigit(3, true)  // Cmd+3 -> slot index 2

        expect(getActionBarState().slots[2]?.kind).toBe("nodeGroup")
    })

    test("first press restores the lasso; a repeat press zooms to fit it (AB-13)", () => {
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                activeDesignTool="lasso"
                initialActionBar={lassoBar()}
                onActivateLassoTool={() => {}}
            />,
        )
        magerie.flushLayout()

        const vp0 = getNodeGraphDebugState().viewport
        pressDigit(1, false)  // 1st: restore (no camera move)
        const vp1 = getNodeGraphDebugState().viewport
        pressDigit(1, false)  // 2nd: frame the selection
        const vp2 = getNodeGraphDebugState().viewport

        expect(vp1).toEqual(vp0)             // restore leaves the camera put
        expect(vp2).not.toEqual(vp1)         // repeat press frames it: camera moved
        // Zoom to fit, like a node group's repeat press (audit AB-13): the
        // zoom is the one that fits the lasso, not the default.
        expect(Math.abs(vp2.scale - 1) > 0.01).toBe(true)
    })
})

// Brush slots (#256 Phase 4)
// Brush slots are assigned via drag from the brush picker (UI source pending);
// here the slot is seeded through initialActionBar and recalled. Recall
// dispatches to the App's onRecallBrush, which picks the preset.

describe("action bar - brush slots", () => {
    test("recalling a brush slot dispatches the stored presetId to onRecallBrush", () => {
        let recalled: string | null = null
        const bar: ActionBarData = createEmptyActionBar()
        bar.slots[0] = { kind: "brush", presetId: "builtin:ink" }

        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={bar}
                onRecallBrush={(id) => { recalled = id }}
            />,
        )
        magerie.flushLayout()

        pressDigit(1, false)  // key "1" → slot index 0
        expect(recalled).toBe("builtin:ink")
    })

    test("a brush slot does not change the node selection on recall", () => {
        const bar: ActionBarData = createEmptyActionBar()
        bar.slots[0] = { kind: "brush", presetId: "builtin:ink" }

        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={bar}
                onRecallBrush={() => {}}
            />,
        )
        magerie.flushLayout()

        selectNode("node-a")
        const before = getNodeGraphDebugState().selectedNodeIds
        pressDigit(1, false)
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(before)
    })

    // Omni Library brushes fill a slot by assetRef, not presetId (#259 Part B).
    // An embedded (in-document) ref recalls via its node-derived preset (so it
    // picks up live shape/grain); a cross-library ref (mal / userLib) is handed
    // to the App's onRecallBrushAsset to resolve + apply.
    test("recalling an embedded brush slot dispatches node:<id> to onRecallBrush", () => {
        let recalled: string | null = null
        const bar: ActionBarData = createEmptyActionBar()
        bar.slots[0] = { kind: "brush", assetRef: { kind: "embedded", id: "brush-node-7" } }

        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={bar}
                onRecallBrush={(id) => { recalled = id }}
            />,
        )
        magerie.flushLayout()

        pressDigit(1, false)
        expect(recalled).toBe("node:brush-node-7")
    })

    test("recalling a cross-library brush slot dispatches the assetRef to onRecallBrushAsset", () => {
        let recalledRef: unknown = null
        let recalledPreset: string | null = null
        const bar: ActionBarData = createEmptyActionBar()
        bar.slots[0] = { kind: "brush", assetRef: { kind: "mal", id: "charcoal" } }

        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={bar}
                onRecallBrush={(id) => { recalledPreset = id }}
                onRecallBrushAsset={(ref) => { recalledRef = ref }}
            />,
        )
        magerie.flushLayout()

        pressDigit(1, false)
        expect(recalledRef).toEqual({ kind: "mal", id: "charcoal" })
        expect(recalledPreset).toBeNull()   // the presetId path is NOT taken for a cross-library ref
    })
})

// useActionBar hook unit tests

describe("useActionBar - hook helpers", () => {
    test("setSlot stores a slot and fires onChange with the full bar", () => {
        // Drive the hook directly via a probe component instead of the full
        // NodeGraph - keeps the assertion close to the helper.
        let last: ActionBarData | null = null
        let setSlot: any = null

        function Probe() {
            const r = useActionBar({ onChange: (d) => { last = d } })
            setSlot = r.setSlot
            return null
        }

        mountTestHarness(<Probe />)

        setSlot(0, { kind: "nodeGroup", nodeIds: ["n1", "n2"], connectionIds: ["c1"], strokeIds: ["s1"] })
        expect(last).not.toBeNull()
        expect(last!.slots).toHaveLength(10)
        expect(last!.slots[0]).toEqual({ kind: "nodeGroup", nodeIds: ["n1", "n2"], connectionIds: ["c1"], strokeIds: ["s1"] })
        expect(last!.slots[1]).toBeNull()
    })

    test("getSlot reads the latest slot; null clears it", () => {
        let setSlot: any = null
        let getSlot: any = null

        function Probe() {
            const r = useActionBar()
            setSlot = r.setSlot
            getSlot = r.getSlot
            return null
        }

        mountTestHarness(<Probe />)

        setSlot(3, { kind: "color", color: { r: 1, g: 0, b: 0 } })
        expect(getSlot(3)).toEqual({ kind: "color", color: { r: 1, g: 0, b: 0 } })
        setSlot(3, null)
        expect(getSlot(3)).toBeNull()
    })

    test("setSlot with out-of-range index is a no-op (no onChange)", () => {
        let onChangeCalls = 0
        let setSlot: any = null

        function Probe() {
            const r = useActionBar({ onChange: () => { onChangeCalls++ } })
            setSlot = r.setSlot
            return null
        }

        mountTestHarness(<Probe />)

        setSlot(-1, { kind: "color", color: { r: 0, g: 0, b: 0 } })
        setSlot(10, { kind: "color", color: { r: 0, g: 0, b: 0 } })
        setSlot(99, { kind: "color", color: { r: 0, g: 0, b: 0 } })

        expect(onChangeCalls).toBe(0)
    })

    test("initial bar is normalized to length 10", () => {
        let data: ActionBarData | null = null

        function Probe() {
            const r = useActionBar({
                initial: { slots: [{ kind: "color", color: { r: 0, g: 0, b: 0 } }] },
            })
            data = r.data
            return null
        }

        mountTestHarness(<Probe />)

        expect(data!.slots.length).toBe(10)
        expect(data!.slots[0]).toEqual({ kind: "color", color: { r: 0, g: 0, b: 0 } })
        expect(data!.slots[1]).toBeNull()
        expect(data!.slots[9]).toBeNull()
    })
})

// Persistence: real save/reopen round-trip via DocumentHandle
//
// Exercises the actual write path used by NodeGraph's `handle.updateWorkspace`
// call: write groups, save the .mage, reopen, verify the slots survived. Also
// covers the Save-As path where the workspace must be migrated to a new file
// (regression test for the silent data loss fixed in `saveToPath`).

describeIf(hasArchive() && hasNativeFS(), "action bar - persistence (.mage round-trip)", () => {
    let testDir: string
    let docPath: string

    beforeEach(async () => {
        const fs = getFS()
        const timestamp = Date.now()
        const random = Math.floor(Math.random() * 10000)
        testDir = fs.join(fs.tempDir, `magerie-actionbar-test-${timestamp}-${random}`)
        fs.mkdir(testDir)
        docPath = fs.join(testDir, "test.mage")
    })

    afterEach(async () => {
        const fs = getFS()
        if (testDir) {
            await fs.deleteRecursive(testDir)
        }
    })

    test("save -> reopen restores actionBar (and preserves brushSlots)", () => {
        const bar: ActionBarData = {
            slots: [
                { kind: "nodeGroup", nodeIds: ["node-a", "node-b"], connectionIds: ["conn-1"], strokeIds: [] },
                null,
                { kind: "color", color: { r: 0.5, g: 0.25, b: 0.75 } },
                { kind: "nodeGroup", nodeIds: ["node-c"], connectionIds: [], strokeIds: ["stroke-1"] },
                null, null, null, null, null,
                { kind: "brush", presetId: "builtin:charcoal" },
            ],
        }

        const createResult = createDocument(docPath, "Persistence Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return

        const handle = createResult.value
        handle.updateWorkspace({
            brushSlots: [null, "preset-1"],
            actionBar: bar,
        })
        const saveResult = handle.save()
        expect(saveResult.ok).toBe(true)
        handle.close()

        const reopen = openDocument(docPath)
        expect(reopen.ok).toBe(true)
        if (!reopen.ok) return

        const ws = reopen.value.document.workspace
        expect(ws).not.toBe(undefined)
        expect(ws!.brushSlots).toEqual([null, "preset-1"])
        expect(ws!.actionBar).toEqual(bar)
    })

    test("Save-As: workspace migrates across paths (regression)", () => {
        const fs = getFS()
        const altPath = fs.join(testDir, "saved-as.mage")

        const bar: ActionBarData = {
            slots: [
                { kind: "nodeGroup", nodeIds: ["node-a"], connectionIds: [], strokeIds: [] },
                null, null,
                { kind: "lasso", selection: { ops: [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }] }], version: 1 } },
                null, null, null, null, null,
                { kind: "nodeGroup", nodeIds: [], connectionIds: ["conn-z"], strokeIds: [] },
            ],
        }

        // Open original at docPath, set workspace, save.
        const createResult = createDocument(docPath, "Save-As Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const original = createResult.value
        original.updateWorkspace({ actionBar: bar })
        original.save()

        // Mimic saveToPath's Save-As migration: snapshot workspace, close,
        // open new path, restore workspace, save.
        const snapshot = original.document.workspace
        original.close()

        const newCreate = createDocument(altPath, "Save-As Test")
        expect(newCreate.ok).toBe(true)
        if (!newCreate.ok) return
        const fresh = newCreate.value
        if (snapshot) fresh.updateWorkspace(snapshot)
        const saveResult = fresh.save()
        expect(saveResult.ok).toBe(true)
        fresh.close()

        // Reopen the new path; the bar should be intact.
        const reopen = openDocument(altPath)
        expect(reopen.ok).toBe(true)
        if (!reopen.ok) return
        expect(reopen.value.document.workspace?.actionBar).toEqual(bar)
    })

    test("nodeGroup strokeIds round-trip alongside nodes/connections", () => {
        const bar: ActionBarData = {
            slots: [
                { kind: "nodeGroup", nodeIds: ["n1"], connectionIds: ["c1"], strokeIds: ["s1", "s2"] },
                null, null, null, null, null, null, null, null, null,
            ],
        }

        const createResult = createDocument(docPath, "Stroke Persist")
        if (!createResult.ok) throw new Error(`createDocument failed: ${createResult.error.message}`)
        const handle = createResult.value
        handle.updateWorkspace({ actionBar: bar })
        handle.save()
        handle.close()

        const reopen = openDocument(docPath)
        if (!reopen.ok) throw new Error(`openDocument failed: ${reopen.error.message}`)
        const slot0 = reopen.value.document.workspace?.actionBar?.slots?.[0]
        expect(slot0 && slot0.kind === "nodeGroup" ? slot0.strokeIds : null).toEqual(["s1", "s2"])
    })
})

// F-shortcut framing covers strokes + connections
//
// Regression: F (zoomToFit) used to only consider selected nodes. With strokes
// or connections selected (and no nodes), F was a no-op. Now zoomToFit takes
// optional connectionIds + strokeIds and folds them into the bounds.

function makeStroke(id: string, points: Array<{ x: number; y: number }>): PenStroke {
    return {
        id,
        points: points.map(p => ({ x: p.x, y: p.y, pressure: 0.5 })),
        color: "#ffffff",
        size: 4,
    }
}

function clickAt(x: number, y: number): void {
    pointerSequence([
        { type: "down", x, y },
        { type: "up", x, y },
    ])
}

describe("zoomToFit - strokes and connections", () => {
    test("F frames a selected stroke (no nodes selected)", () => {
        // Horizontal stroke at world y=400, x=200..400, well clear of nodes.
        // Click at the line's midpoint hits via the Path's native hit-test
        // (Path elements use stroke-shape hit-testing + STROKE_HIT_SLOP).
        const stroke = makeStroke("lone-stroke", [
            { x: 200, y: 400 },
            { x: 300, y: 400 },
            { x: 400, y: 400 },
        ])
        const graph: Graph = {
            ...createGraph(),
            annotations: { strokes: [stroke] },
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} activeDesignTool="pointer" />)
        magerie.flushLayout()

        clickAt(300, 400)

        expect(getNodeGraphDebugState().selectedStrokeIds).toEqual(["lone-stroke"])

        const viewportBefore = getNodeGraphDebugState().viewport

        // Press F → graphZoomToFit command → bridge.zoomToFit() →
        // zoomToFitRef.current() — which now passes stroke ids through.
        pressKey("f", "KeyF")

        const viewportAfter = getNodeGraphDebugState().viewport
        const moved =
            viewportAfter.x !== viewportBefore.x ||
            viewportAfter.y !== viewportBefore.y ||
            viewportAfter.scale !== viewportBefore.scale
        expect(moved).toBe(true)
    })

    test("recall + frame works for a stroke-only group", () => {
        const stroke = makeStroke("g-stroke", [
            { x: 200, y: 400 },
            { x: 300, y: 400 },
            { x: 400, y: 400 },
        ])
        const graph: Graph = {
            ...createGraph(),
            annotations: { strokes: [stroke] },
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} activeDesignTool="pointer" />)
        magerie.flushLayout()

        clickAt(300, 400)
        expect(getNodeGraphDebugState().selectedStrokeIds).toEqual(["g-stroke"])

        pressDigit(1, true)
        const groups = getSelectionGroupsState()
        expect(groups[1]).not.toBeNull()
        expect(groups[1]!.strokeIds).toEqual(["g-stroke"])

        // Clear, then recall — selection is restored to the stroke; viewport
        // unchanged on first press.
        clearSelection()
        const viewportPreRecall = getNodeGraphDebugState().viewport
        pressDigit(1, false)
        expect(getNodeGraphDebugState().selectedStrokeIds).toEqual(["g-stroke"])
        const viewportPostRecall = getNodeGraphDebugState().viewport
        expect(viewportPostRecall.x).toBe(viewportPreRecall.x)

        // Second press → frame the stroke.
        pressDigit(1, false)
        const viewportFramed = getNodeGraphDebugState().viewport
        const moved =
            viewportFramed.x !== viewportPostRecall.x ||
            viewportFramed.y !== viewportPostRecall.y ||
            viewportFramed.scale !== viewportPostRecall.scale
        expect(moved).toBe(true)
    })
})
