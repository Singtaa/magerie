// Opening a document records nothing: no undoable action reaches the app (the
// app marks the document dirty for exactly those, index.tsx
// handleActionApplied) and the undo history stays empty.
//
// The showcase timeline can have a saved height that differs from what
// its tracks need. Resolve that on load (heightFromParams). A resize from
// a mount effect would count as an edit. Open each board through the
// production post-open path with a live pipeline and NodeGraph.
//
// All boards here, including steam-showcase.mage, are optional. Build one
// with ./make-fixture.sh <name> or .\make-fixture.ps1 <name>. Missing
// boards skip their own checks.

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
