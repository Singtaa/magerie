// #745: an undo/redo that leaves the board graph unchanged must not arm the
// undo reset for the NEXT, unrelated board edit.
//
// Cmd+Z walks the unified ActionLog. A graph-snapshot entry restores the
// graph behind onAction's back, so the walk runs a full pipeline reset +
// dirty re-sync itself once it returns (useUndoRedoGraphReset, #825). A PAINT undo walks the native canvas and never
// touches the graph - the old flag stayed armed, and the next board edit
// (say, adding an Image Exporter) ran as an undo result:
//   - a full setPipelineGraph without the engine-only paintVersion, serving
//     the Image node's pre-paint cache entry (the export bug; f240ec12 made
//     that push harmless for paint, export-after-board-undo.test pins it);
//   - onDirtySync(!isAtSavedState) on an edit that is not an undo result,
//     e.g. flagging the document unsaved over a transient active-layer select.

import React, { useMemo } from "react"
import { describe, test, expect, mountTestHarness, flushAll, click } from "./framework"
import { View } from "magerie-react"
import { useGraphActions, createGraphNode } from "../src/node-graph"
import type { Graph, UseGraphActionsResult } from "../src/node-graph"
import { useUndoRedoGraphReset } from "../src/app"
import type { ActionLog } from "../src/actions"

interface Api { actions: UseGraphActionsResult; runUndoRedo: (walk: () => boolean) => void }
let h: Api | null = null
/** The harness as of its latest render. */
function api(): Api {
    if (!h) throw new Error("harness did not mount")
    return h
}
let resets: Graph[] = []
/** What the harness's press runs, inside the click's input dispatch. */
let onPress: (() => void) | null = null
let dirtySyncs: boolean[] = []

function Harness() {
    const initial = useMemo((): Graph => ({
        nodes: [createGraphNode({ type: "noise", x: 0, y: 0, id: "n1" })],
        connections: [],
    }), [])
    const actions = useGraphActions(initial)
    // The production wiring (GraphContentArea).
    const { runUndoRedo } = useUndoRedoGraphReset({
        getGraph: actions.getGraph,
        isAtSavePoint: () => actions.actionLog.isAtSavePoint(),
        onGraphReset: (g) => resets.push(g),
        onDirtySync: (d) => dirtySyncs.push(d),
    })
    h = { actions, runUndoRedo }
    // Pressed, it runs onPress inside the click's input dispatch: one React
    // batch, as Cmd+Z's key dispatch is, so nothing set there renders before
    // the handler returns.
    return <View testID="undo-reset-root" style={{ width: 10, height: 10 }} onPointerDown={() => onPress?.()} />
}

function mount(): void {
    resets = []
    dirtySyncs = []
    h = null
    mountTestHarness(<Harness />)
    flushAll()
}

/** A paint stroke's ledger entry: its walk touches the canvas, never the graph. */
function appendPaintAction(log: ActionLog, counts: { applied: number; reverted: number }) {
    log.append({
        id: `paint-${Date.now()}-${Math.random()}`,
        scope: "node:n1",
        kind: "paint-stroke",
        label: "Paint",
        timestamp: Date.now(),
        apply() { counts.applied++ },
        revert() { counts.reverted++ },
    })
}

function addNode(id: string) {
    api().actions.handleAction({ type: "addNode", node: createGraphNode({ type: "noise", x: 200, y: 0, id }) })
    flushAll()
}

describe("undo/redo graph reset (#745)", () => {
    test("a graph undo resets the pipeline to the restored graph", () => {
        mount()
        addNode("n2")
        expect(resets.length).toBe(0)
        api().runUndoRedo(() => api().actions.undo())
        flushAll()
        expect(resets.length).toBe(1)
        expect(resets[0].nodes.some(n => n.id === "n2")).toBe(false)
        // Back at the initial (saved) graph.
        expect(dirtySyncs).toEqual([false])
    })

    test("inside an input dispatch, the reset runs before the handler returns (#825)", () => {
        mount()
        addNode("n2")
        // Liveness: the edit landed.
        expect(api().actions.graph.nodes.some(n => n.id === "n2")).toBe(true)
        let inHandler = -1
        onPress = () => {
            api().runUndoRedo(() => api().actions.undo())
            inHandler = resets.length
        }
        try {
            click("undo-reset-root")
        } finally {
            onPress = null
        }
        // Liveness: the press ran the walk.
        expect(`handler ran: ${inHandler >= 0}`).toBe("handler ran: true")
        // The walk itself reset the pipeline, inside the batch. An armed flag
        // waited for the restore's render, after the batch: 0 here.
        expect(`resets inside the handler: ${inHandler}`).toBe("resets inside the handler: 1")
        expect(resets[0].nodes.some(n => n.id === "n2")).toBe(false)
    })

    test("a paint undo does not turn the next board edit into an undo reset", () => {
        mount()
        const counts = { applied: 0, reverted: 0 }
        appendPaintAction(api().actions.actionLog, counts)
        api().runUndoRedo(() => api().actions.undo())
        flushAll()
        // Liveness: the walk really reverted the paint entry.
        expect(counts.reverted).toBe(1)
        // The next step: add the Image Exporter.
        addNode("exporter")
        // Liveness: the edit landed.
        expect(api().actions.graph.nodes.some(n => n.id === "exporter")).toBe(true)
        expect(resets.length).toBe(0)
        expect(dirtySyncs.length).toBe(0)
    })

    test("a paint redo does not turn the next board edit into an undo reset", () => {
        mount()
        const counts = { applied: 0, reverted: 0 }
        appendPaintAction(api().actions.actionLog, counts)
        api().runUndoRedo(() => api().actions.undo())
        flushAll()
        api().runUndoRedo(() => api().actions.redo())
        flushAll()
        expect(counts.applied).toBe(1)
        addNode("exporter")
        expect(api().actions.graph.nodes.some(n => n.id === "exporter")).toBe(true)
        expect(resets.length).toBe(0)
        expect(dirtySyncs.length).toBe(0)
    })

    test("a paint undo then a quiet write (active-layer select) runs no reset and no dirty sync", () => {
        mount()
        api().actions.markSaved()
        flushAll()
        const counts = { applied: 0, reverted: 0 }
        appendPaintAction(api().actions.actionLog, counts)
        api().runUndoRedo(() => api().actions.undo())
        flushAll()
        expect(counts.reverted).toBe(1)
        // A transient write: no history entry, no content change.
        api().actions.handleAction({ type: "paramChange", nodeId: "n1", paramKey: "scale", value: 7, interim: false, transient: true })
        flushAll()
        // Liveness: the quiet write landed.
        expect((api().actions.graph.nodes.find(n => n.id === "n1")!.params as Record<string, unknown>).scale).toBe(7)
        // The armed flag used to misroute it: a full reset plus
        // onDirtySync(true), flagging the document unsaved over a layer select.
        expect(resets.length).toBe(0)
        expect(dirtySyncs.length).toBe(0)
    })
})
