// Adding a Video Timeline records one undo step and drops none (#751).
//
// Field report (hero video plan, 6 Oct): during a Tab-add of a Video
// Timeline, stderr showed "[ActionLog] Append(...) refused: reentrant call
// during a ledger mutation" and the step was dropped from undo. The slow save
// running at the time was not the cause. A new Timeline spawned at the
// definition's default height (240) while it renders at its track-count
// height (166 for the default tracks), so its mount effect wrote the
// correction. That effect ran inside the add's own append: the append's
// stateChanged listener re-renders synchronously (legacy root, no batching),
// React flushes pending passive effects first, and the correction's append
// arrived while the ledger was still mutating. The graph took the new height
// but the ledger did not, so the add's undo snapshot no longer matched the
// board.
//
// Now a new Timeline spawns at the height it renders at, so nothing writes on
// mount. The add happens from outside React, as a Tab-add or an agent call
// does, which is the condition the refusal needs.
//
// The same mount effect corrected a SAVED height too: fixtures/steam-showcase
// stores its Timeline at 320 where three tracks render at 166, so opening it
// left the board dirty with one "Resize node" undo step nobody made. The
// height now follows the tracks without an edit of its own (heightFromParams):
// corrected as a document loads, committed with every track edit.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, getRect, rightClick, click, settle } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, useGraphActions, createGraphNode, documentNodeToGraphNode, isUndoableAction } from "../src/node-graph"
import { videoTimelineHeight } from "../src/node-graph/videoNodeShared"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import type { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { ContextMenuProvider } from "../src/components"

const registry = new CommandRegistry()
let api: { dispatch: (a: NodeGraphAction) => void, log: ActionLog, graph: () => Graph } | null = null

/** useGraphActions owns the ledger and NodeGraph shares it, as in the app. */
function Harness({ initialGraph, undoable }: { initialGraph?: Graph; undoable?: NodeGraphAction[] } = {}) {
    const initial: Graph = initialGraph ?? { nodes: [createGraphNode({ type: "noise", id: "n0", x: 40, y: 40 })], connections: [] }
    const { graph, handleAction: applyAction, actionLog } = useGraphActions(initial)
    // The app marks the document dirty for exactly these (index.tsx
    // handleActionApplied): an undoable action is an edit.
    const handleAction = (a: NodeGraphAction) => {
        if (isUndoableAction(a)) undoable?.push(a)
        applyAction(a)
    }
    const graphRef = useRef(graph)
    graphRef.current = graph
    useEffect(() => { api = { dispatch: handleAction, log: actionLog, graph: () => graphRef.current } }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={registry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View testID="harness-root" style={{ width: 1200, height: 800 }}>
                            <NodeGraph initialGraph={graph} actionLog={actionLog} onAction={handleAction} />
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function consoleErrorsDuring(fn: () => void): string[] {
    const errors: string[] = []
    const orig = console.error
    console.error = (...args: unknown[]) => { errors.push(args.map(String).join(" ")) }
    try { fn() } finally { console.error = orig }
    return errors
}

describe("adding a Video Timeline records one undo step (#751)", () => {
    test("a new Timeline spawns at the height it renders at", () => {
        const node = createGraphNode({ type: "videoTimeline", id: "t1", x: 0, y: 0 })
        const tracks = (node.params as { tracks?: unknown[] }).tracks ?? []
        expect(tracks.length).toBeGreaterThan(0)
        expect(node.height).toBe(videoTimelineHeight(tracks as Array<{ kind?: "video" | "audio" }>))
    })

    test("an add from outside React is one undo step, nothing refused, and one Cmd+Z removes it", () => {
        mountTestHarness(<Harness />)
        flushAll()
        const log = api!.log
        const before = log.getState().undoCount
        const node = createGraphNode({ type: "videoTimeline", id: "t1", x: 300, y: 200 })
        const errors = consoleErrorsDuring(() => {
            api!.dispatch({ type: "addNode", node })
            flushAll()
        })
        // Liveness: the Timeline really mounted (its mount effect ran).
        expect(getRect("node-t1").height).toBeGreaterThan(0)

        expect(errors.filter(e => e.includes("refused"))).toEqual([])
        expect(log.getState().undoCount).toBe(before + 1)
        // The board matches the add's snapshot: no correction was written.
        expect(api!.graph().nodes.find(n => n.id === "t1")?.height).toBe(node.height)

        log.undo()
        flushAll()
        expect(api!.graph().nodes.some(n => n.id === "t1")).toBe(false)
        expect(log.getState().undoCount).toBe(before)
    })
})

type Tracks = Array<{ kind?: "video" | "audio"; clips: unknown[] }>
const threeTracks = (): Tracks => [{ clips: [] }, { clips: [] }, { clips: [] }]

/** A Timeline as a document stores it, saved at a height its tracks no
 *  longer render at (steam-showcase.mage: 320 for three tracks). */
function staleTimelineDocNode() {
    return {
        id: "t1", type: "videoTimeline", x: 300, y: 200, width: 640, height: 320, label: "Festival Cut",
        params: { tracks: threeTracks(), width: 1920, height: 1080, fps: 30 },
    }
}

describe("a Timeline's height follows its tracks without an edit of its own", () => {
    test("a Timeline saved at a stale height loads at its track height", () => {
        const node = documentNodeToGraphNode(staleTimelineDocNode() as Parameters<typeof documentNodeToGraphNode>[0])
        expect(node.height).toBe(videoTimelineHeight(threeTracks()))
        expect(node.width).toBe(640)
    })

    test("opening a board with that Timeline records nothing: no undoable action, no undo step", () => {
        const graph: Graph = { nodes: [documentNodeToGraphNode(staleTimelineDocNode() as Parameters<typeof documentNodeToGraphNode>[0])], connections: [] }
        const undoable: NodeGraphAction[] = []
        mountTestHarness(<Harness initialGraph={graph} undoable={undoable} />)
        flushAll()
        flushAll()
        // Liveness: the Timeline mounted, at its track height.
        expect(getRect("node-t1").height).toBe(videoTimelineHeight(threeTracks()))
        expect(undoable.map(a => a.type)).toEqual([])
        expect(api!.log.getState().undoCount).toBe(0)
    })

    test("adding a track commits the new height with the tracks: one undo step, and one Cmd+Z restores both", async () => {
        magerie.setWindowSize(1400, 1200)
        const start = createGraphNode({ type: "videoTimeline", id: "t1", x: 300, y: 200, params: { tracks: [{ clips: [] }, { clips: [] }] } })
        const undoable: NodeGraphAction[] = []
        mountTestHarness(<Harness initialGraph={{ nodes: [start], connections: [] }} undoable={undoable} />)
        flushAll()
        const h2 = videoTimelineHeight(2)
        expect(api!.graph().nodes[0].height).toBe(h2)
        // The gutter's own menu, as a person adds a track: Add Track Above.
        rightClick("timeline-lanelabel-t1-0")
        await settle("getRect('context-menu').width > 0", () => getRect("context-menu").width > 0, { budgetMs: 2000 })
        click("context-menu-item-0")
        flushAll()
        flushAll()
        const node = api!.graph().nodes[0]
        expect(((node.params as { tracks: unknown[] }).tracks).length).toBe(3)
        expect(node.height).toBe(videoTimelineHeight(3))
        expect(undoable.map(a => a.type)).toEqual(["paramChange"])
        expect(api!.log.getState().undoCount).toBe(1)

        api!.log.undo()
        flushAll()
        flushAll()
        const back = api!.graph().nodes[0]
        expect(((back.params as { tracks: unknown[] }).tracks).length).toBe(2)
        expect(back.height).toBe(h2)
        expect(getRect("node-t1").height).toBe(h2)
        // Nothing re-corrected after the undo, so redo is still there.
        expect(api!.log.getState().undoCount).toBe(0)
        expect(api!.log.canRedo).toBe(true)
    })
})
