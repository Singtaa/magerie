// What the live players' follow pass costs a frame, cover test included
// (docs/proposals/webpage-video.md section 6): on the biggest committed
// board (fixtures/steam-showcase.mage), with 0, 1 and 6 players over its
// largest nodes. A local page stands in for the player: nothing reaches
// the network. The numbers print as [WV-COST]; the bound is a regression
// guard well above the 0.5 ms target, which the log line reports against.

import React, { useCallback, useEffect } from "react"
import { describeIf, test, expect, skip, mountTestHarness, advanceFrames, flushAll, elementExists, wallSleep, repoPath, missing, notBuilt, getRect } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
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
import { PLAYER_BASE_URL } from "../src/webvideo"

const PAGE = "<!doctype html><body style=\"margin:0;background:#204060\"></body>"
const emptyRegistry = new CommandRegistry<{}>()

function toExec(n: GraphNode): ExecutableNode {
    return { ...n, params: (n.params ?? {}) as ExecutableNode["params"] } as ExecutableNode
}

function Harness({ initialGraph, handle }: { initialGraph: Graph; handle: DocumentHandle }) {
    const pipe = usePipeline({ autoExecute: true, debounceMs: 10, readAsset: (ref) => handle.readAsset(ref) })
    // The engine goes with the board, its retry waits with it (#897).
    useEffect(() => () => pipe.dispose(), [pipe.dispose])
    const { graph, handleAction, actionLog } = useGraphActions(initialGraph)
    const onAction = useCallback((a: NodeGraphAction) => { handleAction(a) }, [handleAction])
    useEffect(() => {
        pipe.setGraph(initialGraph.nodes.map(toExec), initialGraph.connections)
        syncInstanceSharedState(initialGraph.nodes.map(toExec), pipe.getNodeInstanceState, pipe.setNodeInstanceState)
        restoreCanvasData(handle.document, pipe.setNodeInstanceState)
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
                            />
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describeIf(hasArchive() && hasNativeFS(), "webVideo: the follow pass's cost on the showcase board", () => {
    test("0, 1 and 6 players: microseconds a frame, cover test included", async () => {
        if (!magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        if (!magerie.fs.exists(`${repoPath("fixtures")}/steam-showcase.mage`)) return skip(notBuilt("steam-showcase"))
        magerie.setWindowSize(1600, 1000)
        const opened = openDocumentReadOnly(`${repoPath("fixtures")}/steam-showcase.mage`, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) return
        const handle = opened.value
        // The showcase's clips, from the repo (test-helpers/showcaseClips.ts).
        const graph = withRepoClips(buildGraphFromMageDoc(handle.document))
        restoreFlipbookFrames(handle.document, handle)
        const ids: number[] = []
        try {
            mountTestHarness(<Harness initialGraph={graph} handle={handle} />)
            for (let i = 0; i < 20; i++) {
                advanceFrames(2)
                await wallSleep(25)
            }
            flushAll()
            expect(graph.nodes.filter(n => !elementExists(`node-${n.id}`)).map(n => n.id)).toEqual([])
            // The six largest nodes, each its own anchor and owner.
            // Not Frames: the nodes inside a Frame are painted over it.
            const big = graph.nodes
                .filter(n => n.type !== "vectorFrame")
                .map(n => ({ id: `node-${n.id}`, r: getRect(`node-${n.id}`) }))
                .filter(n => n.r.width >= 200 && n.r.height >= 200)
                .sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)
                .slice(0, 6)
            expect(big.length).toBe(6)
            const cost = (runs: number) => magerie.webVideo._followCostUsForTests(runs)
            cost(50)   // warm
            const results: string[] = []
            const at: Record<number, number> = {}
            for (const n of [0, 1, 6]) {
                while (ids.length < n) {
                    const anchor = big[ids.length].id
                    ids.push(magerie.webVideo.open({ anchorTestId: anchor, html: PAGE, baseUrl: PLAYER_BASE_URL, ownerTestId: anchor }, () => {}))
                }
                advanceFrames(1)
                at[n] = cost(500)
                results.push(`${n}: ${at[n].toFixed(1)} us`)
            }
            const shown = magerie.webVideo._liveForTests().filter(p => p.shown).length
            console.log(`[WV-COST] showcase ${graph.nodes.length} nodes, ${shown} of 6 shown; ${results.join(", ")}; target < 500 us`)
            expect(ids.every(id => id > 0)).toBe(true)
            expect(at[6]).toBeLessThan(2000)
        } finally {
            for (const id of ids) magerie.webVideo.close(id)
            releaseAllFlipbookSessions()
            handle.close()
        }
    })
})
