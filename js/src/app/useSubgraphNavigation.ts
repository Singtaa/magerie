// Subgraph descent and ascent: each frame captures the parent graph, its
// viewport and its Action Bar. subgraphPathRef stays App-owned (earlier App
// closures read it) and is synced every render.

import { useCallback, useRef, useState } from "react"
import { commitFramesWithActionBars, getSubgraphActionBar, loadSubgraphInternalGraph } from "../node-graph"
import type { Graph } from "../node-graph"
import { toExecutableNodes } from "../pipeline"
import { createEmptyActionBar } from "../action-bar"
import type { SubgraphFrame, UseSubgraphNavigationOptions, UseSubgraphNavigationResult } from "./types"
import type { BoardView, SavedSubgraphLevel } from "../document"
import { restoreSubgraphFrames } from "./boardPosition"
import { flushSync } from "../reconciler"

// Every swap below changes level: the level left keeps its pipeline state.
const LEVEL_SWAP = { levelSwap: true } as const

export function useSubgraphNavigation(options: UseSubgraphNavigationOptions): UseSubgraphNavigationResult {
    const {
        graphRef,
        subgraphPathRef,
        graphBridgeRef,
        currentActionBarRef,
        setActionBarSeed,
        isPlayingRef,
        pauseRef,
        navigateBoard,
        setPipelineGraph,
        setIsDirty,
        seedEnteredInside,
    } = options

    // A ref, so an inline seed never changes enterSubgraph (a board prop).
    const seedEnteredInsideRef = useRef(seedEnteredInside)
    seedEnteredInsideRef.current = seedEnteredInside

    const [subgraphPath, setSubgraphPath] = useState<SubgraphFrame[]>([])
    subgraphPathRef.current = subgraphPath

    /** One-shot. */
    const [restoredViewport, setRestoredViewport] = useState<{ x: number; y: number; scale: number } | undefined>(undefined)
    /** For a level restored from the file. Cleared on enter. */
    const [restoredView, setRestoredView] = useState<BoardView | undefined>(undefined)
    const [showSubgraphPopover, setShowSubgraphPopover] = useState(false)
    const [showMainBoardPopover, setShowMainBoardPopover] = useState(false)

    // A step in that waits for a fed Subgraph's frame goes when any other
    // navigation comes first.
    const entryTokenRef = useRef(0)

    /** The swap into `nodeId`'s inside, on the level as it is now. */
    const stepIn = useCallback((nodeId: string) => {
        const node = graphRef.current.nodes.find(n => n.id === nodeId)
        if (node?.type !== "subgraph") return

        const vp = graphBridgeRef.current?.getViewport()
        const frame: SubgraphFrame = {
            nodeId,
            label: node.label || "Subgraph",
            graph: graphRef.current,
            viewport: vp ? { x: vp.x, y: vp.y, scale: vp.scale } : undefined,
            actionBar: currentActionBarRef.current,
        }

        const internalGraph: Graph = loadSubgraphInternalGraph(node)
        const childActionBar = getSubgraphActionBar(node) ?? createEmptyActionBar()

        setRestoredViewport(undefined)
        setRestoredView(undefined)
        setShowSubgraphPopover(false)
        setShowMainBoardPopover(false)
        // The ref moves now, not at the next render: the history reads the
        // level from it, and a second step before that render starts here.
        const nextPath = [...subgraphPathRef.current, frame]
        subgraphPathRef.current = nextPath
        setSubgraphPath(nextPath)
        graphRef.current = internalGraph
        currentActionBarRef.current = childActionBar
        setActionBarSeed(childActionBar)
        navigateBoard()
        setPipelineGraph(toExecutableNodes(internalGraph.nodes), internalGraph.connections, LEVEL_SWAP)
        // Navigation is not an edit: no setIsDirty.
    }, [setPipelineGraph, subgraphPathRef, graphRef, graphBridgeRef, currentActionBarRef, setActionBarSeed, navigateBoard])

    /** `now`: an undo walking levels, which cannot wait for a seed. */
    const enterLevel = useCallback((nodeId: string, now: boolean) => {
        const node = graphRef.current.nodes.find(n => n.id === nodeId)
        if (!node) {
            // An instance whose source lives at another level.
            console.warn(`[instancing] cannot enter subgraph: source "${nodeId}" is not in the current graph level`)
            return
        }
        if (node.type !== "subgraph") return
        const token = ++entryTokenRef.current

        // Before the swap, or it races the animation tick; before the seed,
        // which reads the paused playhead.
        if (isPlayingRef.current) pauseRef.current()
        // Before the swap: it reads what this level's last pass fed the inside.
        const seeding = seedEnteredInsideRef.current?.(nodeId, loadSubgraphInternalGraph(node),
            { now, stillWanted: () => entryTokenRef.current === token })
        if (!seeding) {
            stepIn(nodeId)
            return
        }
        // A Subgraph fed a video steps in once its frame is seeded (#1060).
        void seeding.then(() => {
            if (entryTokenRef.current === token) stepIn(nodeId)
        })
    }, [graphRef, isPlayingRef, pauseRef, stepIn])

    const enterSubgraph = useCallback((nodeId: string) => enterLevel(nodeId, false), [enterLevel])

    /** Each level's live bar is folded into its sidecar, so a save from inside
     *  a subgraph never loses one. */
    const reconstructRootGraph = useCallback((): Graph => {
        const path = subgraphPathRef.current
        if (path.length === 0) return graphRef.current
        return commitFramesWithActionBars(path, graphRef.current, currentActionBarRef.current)
    }, [subgraphPathRef, graphRef, currentActionBarRef])

    const exitSubgraph = useCallback((targetDepth: number) => {
        // A crumb pressed while a step in waits keeps the person here.
        entryTokenRef.current++
        const path = subgraphPathRef.current
        if (path.length === 0) return

        const currentGraph = commitFramesWithActionBars(
            path.slice(targetDepth),
            graphRef.current,
            currentActionBarRef.current,
        )

        // The level we return to parked its view on path[targetDepth]: a
        // viewport if live, its saved view if restored from the file.
        const targetFrame = path[targetDepth]
        const viewport = targetFrame.viewport
        const view = viewport ? undefined : targetFrame.view

        const restoredActionBar = path[targetDepth].actionBar ?? createEmptyActionBar()

        if (isPlayingRef.current) pauseRef.current()

        const newPath = path.slice(0, targetDepth)
        setRestoredViewport(viewport)
        setRestoredView(view)
        subgraphPathRef.current = newPath
        setSubgraphPath(newPath)
        graphRef.current = currentGraph
        currentActionBarRef.current = restoredActionBar
        setActionBarSeed(restoredActionBar)
        navigateBoard()
        setPipelineGraph(toExecutableNodes(currentGraph.nodes), currentGraph.connections, LEVEL_SWAP)
    }, [setPipelineGraph, subgraphPathRef, graphRef, currentActionBarRef, setActionBarSeed,
        isPlayingRef, pauseRef, navigateBoard])

    // An undo of a step made at another level comes here first. Each hop is
    // rendered (flushSync) before the next parks the viewport it leaves. A
    // multi-step walk (MCP undo_redo) has written graphRef already; the walk
    // resets it itself.
    const goToLevel = useCallback((level: readonly string[]): boolean => {
        const here = subgraphPathRef.current.map(f => f.nodeId)
        let shared = 0
        while (shared < here.length && shared < level.length && here[shared] === level[shared]) shared++
        if (shared < here.length) {
            flushSync(() => exitSubgraph(shared))
        }
        for (let i = shared; i < level.length; i++) {
            const node = graphRef.current.nodes.find(n => n.id === level[i])
            if (node?.type !== "subgraph") return false
            flushSync(() => enterLevel(level[i], true))
        }
        return true
    }, [subgraphPathRef, graphRef, exitSubgraph, enterLevel])

    /** A path that no longer resolves stops at the deepest level that exists.
     *  Never dirties the document. */
    const openSubgraphPath = useCallback((levels: SavedSubgraphLevel[], rootView: BoardView | undefined) => {
        entryTokenRef.current++
        setShowSubgraphPopover(false)
        setShowMainBoardPopover(false)
        setRestoredViewport(undefined)
        const restored = restoreSubgraphFrames(graphRef.current, currentActionBarRef.current, levels, rootView)
        if (!restored) {
            subgraphPathRef.current = []
            setSubgraphPath([])
            setRestoredView(undefined)
            return
        }
        if (isPlayingRef.current) pauseRef.current()
        // Now: a save right after the open must see the path.
        subgraphPathRef.current = restored.frames
        setSubgraphPath(restored.frames)
        setRestoredView(restored.view)
        graphRef.current = restored.graph
        currentActionBarRef.current = restored.actionBar
        setActionBarSeed(restored.actionBar)
        navigateBoard()
        setPipelineGraph(toExecutableNodes(restored.graph.nodes), restored.graph.connections, LEVEL_SWAP)
    }, [setPipelineGraph, subgraphPathRef, graphRef, currentActionBarRef, setActionBarSeed,
        isPlayingRef, pauseRef, navigateBoard])

    const renameSubgraph = useCallback((newName: string) => {
        const path = subgraphPathRef.current
        if (path.length === 0) return
        setSubgraphPath(prev => prev.map((f, i) => {
            if (i !== prev.length - 1) return f
            const updatedNodes = f.graph.nodes.map(n =>
                n.id === f.nodeId ? { ...n, label: newName } : n
            )
            return { ...f, label: newName, graph: { ...f.graph, nodes: updatedNodes } }
        }))
        setIsDirty(true)
    }, [subgraphPathRef, setIsDirty])

    const toggleSubgraphExport = useCallback(() => {
        const path = subgraphPathRef.current
        if (path.length === 0) return
        setSubgraphPath(prev => prev.map((f, i) => {
            if (i !== prev.length - 1) return f
            const node = f.graph.nodes.find(n => n.id === f.nodeId)
            if (!node) return f
            const newExported = !node.exported
            const updatedNodes = f.graph.nodes.map(n =>
                n.id === f.nodeId ? { ...n, exported: newExported || undefined } : n
            )
            return { ...f, graph: { ...f.graph, nodes: updatedNodes } }
        }))
        setIsDirty(true)
    }, [subgraphPathRef, setIsDirty])

    const updateFrameGraphs = useCallback((graphs: ReadonlyMap<number, Graph>) => {
        if (graphs.size === 0) return
        const next = subgraphPathRef.current.map((f, i) => {
            const graph = graphs.get(i)
            return graph ? { ...f, graph } : f
        })
        // Now: a save right after must see it.
        subgraphPathRef.current = next
        setSubgraphPath(next)
        setIsDirty(true)
    }, [subgraphPathRef, setIsDirty])

    return {
        subgraphPath,
        restoredViewport,
        restoredView,
        showSubgraphPopover,
        setShowSubgraphPopover,
        showMainBoardPopover,
        setShowMainBoardPopover,
        enterSubgraph,
        exitSubgraph,
        goToLevel,
        openSubgraphPath,
        reconstructRootGraph,
        renameSubgraph,
        toggleSubgraphExport,
        updateFrameGraphs,
    }
}
