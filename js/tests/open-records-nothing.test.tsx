// Opening a document records nothing: no undoable action reaches the app (the
// app marks the document dirty for exactly those, index.tsx
// handleActionApplied) and the undo history stays empty.
//
// fixtures/steam-showcase.mage opened dirty with one "Resize node" step: its
// Video Timeline was saved at 320 where three tracks render at 166, and the
// Timeline's body corrected that from a mount effect, as an edit. The height
// now follows the tracks as the document loads (heightFromParams). This file
// opens fixture boards the way the app does (the production post-open path
// over a live pipeline and NodeGraph) and holds each to the rule, so the next
// node body that writes on mount fails here, not in a person's title bar.
//
// Only steam-showcase.mage is committed (/fixtures/ is gitignored; the rest
// are built locally with ./make-fixture.sh <name>), so it always runs and a
// missing copy fails. The others are checked where they have been built and
// skip, naming the command, where they have not.

import React, { useCallback, useEffect, useRef } from "react"
import { describeIf, test, expect, skip, mountTestHarness, advanceFrames, flushAll, elementExists, wallSleep, repoPath, missing, notBuilt } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, useGraphActions, isUndoableAction } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import type { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { ContextMenuProvider } from "../src/components"
import { usePipeline, syncInstanceSharedState, type ExecutableNode } from "../src/pipeline"
import { openDocumentReadOnly, hasArchive } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { buildGraphFromMageDoc, restoreCanvasData, restoreFlipbookFrames } from "../src/app"
import { releaseAllFlipbookSessions } from "../src/canvas"
import { hasNativeFS } from "../src/fs"
import type { GraphNode } from "../src/graph-model"
import { withRepoClips } from "./test-helpers"

// The boards.
const FIXTURES: Array<{ file: string; committed: boolean }> = [
    { file: "steam-showcase.mage", committed: false },
    { file: "avatar-frame.mage", committed: false },
    { file: "health-globe.mage", committed: false },
    { file: "subgraph-min.mage", committed: false },
]

const emptyRegistry = new CommandRegistry<{}>()

function toExec(n: GraphNode): ExecutableNode {
    return { ...n, params: (n.params ?? {}) as ExecutableNode["params"] } as ExecutableNode
}

let log: ActionLog | null = null

/** The app's post-open wiring (index.tsx, applyOpenedDocument): the graph
 *  into the pipeline, shared state, restored canvases, NodeGraph sharing the
 *  ledger useGraphActions owns. Every action NodeGraph emits is recorded. */
function Harness({ initialGraph, handle, undoable }: { initialGraph: Graph; handle: DocumentHandle; undoable: NodeGraphAction[] }) {
    const pipe = usePipeline({ autoExecute: true, debounceMs: 10, readAsset: (ref) => handle.readAsset(ref) })
    // The engine goes with the board, its retry waits with it (#897).
    useEffect(() => () => pipe.dispose(), [pipe.dispose])
    const { graph, handleAction, actionLog } = useGraphActions(initialGraph)
    const logRef = useRef(actionLog)
    logRef.current = actionLog
    const onAction = useCallback((a: NodeGraphAction) => {
        if (isUndoableAction(a)) undoable.push(a)
        handleAction(a)
    }, [handleAction, undoable])
    useEffect(() => {
        pipe.setGraph(initialGraph.nodes.map(toExec), initialGraph.connections)
        syncInstanceSharedState(initialGraph.nodes.map(toExec), pipe.getNodeInstanceState, pipe.setNodeInstanceState)
        restoreCanvasData(handle.document, pipe.setNodeInstanceState)
        log = logRef.current
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View testID="harness-root" style={{ width: 1600, height: 1000 }}>
                            <NodeGraph
                                initialGraph={graph}
                                actionLog={actionLog}
                                onAction={onAction}
                                playbackStore={pipe.playbackStore}
                                getNodeInstanceState={pipe.getNodeInstanceState}
                                setNodeInstanceState={pipe.setNodeInstanceState}
                                onRegisterPaintCanvas={(nodeId, textureId, stateKey) => {
                                    pipe.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
                                }}
                            />
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describeIf(hasArchive() && hasNativeFS(), "opening a document records nothing", () => {
    for (const fx of FIXTURES) {
        test(`${fx.file}: no undoable action, an empty undo history`, async () => {
            if (!magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
            const dir = repoPath("fixtures")
            if (!fx.committed && !magerie.fs.exists(`${dir}/${fx.file}`)) {
                return skip(notBuilt(fx.file.replace(/\.mage$/, "")))
            }
            magerie.setWindowSize(1600, 1000)
            const opened = openDocumentReadOnly(`${dir}/${fx.file}`, getNodeRegistry())
            expect(opened.ok).toBe(true)
            if (!opened.ok) return
            const handle = opened.value
            // The showcase's clips, from the repo (test-helpers/showcaseClips.ts).
            const graph = withRepoClips(buildGraphFromMageDoc(handle.document))
            restoreFlipbookFrames(handle.document, handle)
            const undoable: NodeGraphAction[] = []
            log = null
            try {
                mountTestHarness(<Harness initialGraph={graph} handle={handle} undoable={undoable} />)
                // Mount effects, the pipeline's first passes, decodes landing:
                // anything a body writes on load writes in here.
                for (let i = 0; i < 20; i++) {
                    advanceFrames(2)
                    await wallSleep(25)
                }
                flushAll()
                // Liveness: the board mounted, every node on it.
                expect(graph.nodes.length).toBeGreaterThan(0)
                expect(graph.nodes.filter(n => !elementExists(`node-${n.id}`)).map(n => n.id)).toEqual([])
                expect(log).toBeTruthy()

                expect(undoable.map(a => `${a.type}${"nodeId" in a ? ` ${a.nodeId}` : ""}${"paramKey" in a ? ` ${a.paramKey}` : ""}`)).toEqual([])
                expect(log!.getState().undoCount).toBe(0)
            } finally {
                releaseAllFlipbookSessions()
                handle.close()
            }
        })
    }
})
