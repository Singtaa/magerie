// Each committed graph entry is one ActionLog action (scope "graph") whose
// revert and apply set the before / after snapshot. A shared log interleaves
// paint and V-drag actions; without one the hook owns a log of its own.

import { useState, useCallback, useRef, useEffect } from "react"
import type { Graph } from "../types"
import { ActionLog, runAsOneStep } from "../../actions"
import { graphChanged, graphSettled, graphStepped } from "../graphWatchers"
import type { Action, Scope } from "../../actions"
import { syncGraphToNativeShadow } from "../../graph-model"
import { installChildGraphSyncProvider } from "../childGraphShadow"
import { installFrameMembersShadowProvider } from "../frame"
import type { UseGraphHistoryOptions, UseGraphHistoryResult } from "./types"
import { boardNow } from "../../determinism"

let nextActionId = 1
function genId(): string {
    return `g-${Date.now()}-${nextActionId++}`
}

export function useGraphHistory(
    initialGraph: Graph,
    options: UseGraphHistoryOptions = {}
): UseGraphHistoryResult {
    const {
        maxHistorySize = 100,
        mergeDebounceMs = 300,
        actionLog: providedLog,
        getLevel,
    } = options

    const logRef = useRef<ActionLog | null>(null)
    // A provided log is the caller's to release.
    const ownsLogRef = useRef<boolean>(false)
    if (logRef.current === null) {
        if (providedLog) {
            logRef.current = providedLog
        } else {
            logRef.current = new ActionLog()
            ownsLogRef.current = true
        }
        logRef.current.setScopeCap("graph", maxHistorySize)
    }
    const log = logRef.current

    const getLevelRef = useRef(getLevel)
    getLevelRef.current = getLevel
    const levelSourceSetRef = useRef(false)
    if (!levelSourceSetRef.current) {
        levelSourceSetRef.current = true
        log.setLevelSource(() => getLevelRef.current?.() ?? [])
    }

    useEffect(() => {
        return () => {
            if (ownsLogRef.current && logRef.current) {
                logRef.current.release()
                logRef.current = null
                ownsLogRef.current = false
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // Every commit / restore pushes the state to the native shadow
    // (syncGraphToNativeShadow) synchronously, so native readers see exactly
    // what React does. React state is the JS input itself.
    const [graph, _setGraphState] = useState<Graph>(initialGraph)
    const currentGraphRef = useRef<Graph>(initialGraph)
    // Without it, native reads before the first commit see an empty or
    // stale graph.
    useEffect(() => {
        // Before the first push, so subgraph nodes carry their child-graph
        // link from the first sync. Idempotent.
        installChildGraphSyncProvider()
        installFrameMembersShadowProvider()
        syncGraphToNativeShadow(currentGraphRef.current)
        // The domains' watchers (graphWatchers.ts): meshes on a Skeleton
        // wire wear it.
        graphSettled(() => currentGraphRef.current)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // The graph the watchers' `change` last heard of: a gesture's ref-only
    // frames are no change until its commit.
    const watchedGraphRef = useRef<Graph>(initialGraph)

    /** Same reference to native, React state and ref: snapshot consumers
     *  compare identity. `swap`: another level or document, not an edit. */
    const commit = useCallback((input: Graph, swap = false): Graph => {
        syncGraphToNativeShadow(input)
        const before = watchedGraphRef.current
        watchedGraphRef.current = input
        currentGraphRef.current = input
        if (!swap) graphChanged(before, input)
        _setGraphState(input)
        return input
    }, [])

    /** Undo / redo: back to the snapshot's exact reference. */
    const restore = useCallback((snapshot: Graph): void => { commit(snapshot) }, [commit])

    /**
     * Gesture frames: ref only, no render and NO native push (60 Hz, and no
     * consumer reads native at gesture rate). The gesture's final commit
     * catches the shadow up.
     */
    const commitRefOnly = useCallback((input: Graph): Graph => {
        currentGraphRef.current = input
        return input
    }, [])

    // Captured on a gesture's FIRST action: the undo target.
    const gestureStartGraph = useRef<Graph | null>(null)

    const isMerging = useRef(false)

    const lastUpdateTime = useRef<number>(0)

    const makeGraphAction = useCallback((
        before: Graph,
        after: Graph,
        label?: string,
        scope: Scope = "graph",
    ): Action => {
        return {
            id: genId(),
            scope,
            kind: "graph-snapshot",
            label: label ?? "Edit graph",
            timestamp: boardNow(),
            apply()  { restore(after) },
            revert() { restore(before) },
            retainedGraphs: [before, after],
        }
    }, [restore])

    const updateGraph = useCallback((
        newGraph: Graph,
        label?: string,
        merge?: boolean,
        scope: Scope = "graph",
    ): boolean => {
        const now = boardNow()
        const timeSinceLastUpdate = now - lastUpdateTime.current
        lastUpdateTime.current = now

        const previousGraph = currentGraphRef.current

        if (merge) {
            if (!gestureStartGraph.current) {
                gestureStartGraph.current = previousGraph
            }
            if (timeSinceLastUpdate < mergeDebounceMs) {
                commitRefOnly(newGraph)
                isMerging.current = true
                return true
            }
            // Window expired: commit, but the entry waits for the gesture end.
            commit(newGraph)
            isMerging.current = true
            return true
        }

        if (gestureStartGraph.current) {
            // Always an entry, even for a drag released where it started.
            const start = gestureStartGraph.current
            runAsOneStep(() => {
                const derived = commit(newGraph)
                log.append(makeGraphAction(start, derived, label, scope))
                graphStepped(log, start, derived)
            })
            gestureStartGraph.current = null
            isMerging.current = false
            return true
        }

        // Same ref (a resize handle clicked, not dragged): skip entirely.
        if (newGraph === previousGraph) {
            return false
        }

        // The domains' watchers act in the same step (graphWatchers.ts: a
        // Skeleton wire made or cut wears or unwears its Mesh node).
        runAsOneStep(() => {
            const derived = commit(newGraph)
            log.append(makeGraphAction(previousGraph, derived, label, scope))
            graphStepped(log, previousGraph, derived)
        })
        return true
    }, [log, makeGraphAction, mergeDebounceMs, commit, commitRefOnly])

    // The save point is a history position in the log, which no write
    // outside the history moves.

    // The board's graph swap (useBoardGraphSwap): another level or document.
    // A gesture in flight belonged to the graph this replaces.
    const setGraph = useCallback((newGraph: Graph) => {
        commit(newGraph, true)
        graphSettled(() => currentGraphRef.current)
        gestureStartGraph.current = null
        isMerging.current = false
    }, [commit])

    // `preserveSavePoint: false` (flipbook bake bookkeeping): no walk can
    // bring the saved state back, so the save point goes. Else edit + Cmd+Z
    // lands "at saved", clears the dirty flag, and the app closes without
    // prompting, losing the write.
    const setGraphQuietly = useCallback((newGraph: Graph, opts?: { preserveSavePoint?: boolean }) => {
        commit(newGraph)
        if (opts?.preserveSavePoint === false) log.invalidateSavePoint()
    }, [commit, log])

    const undo = useCallback((): boolean => {
        // Reverts the top of the log, any scope. Graph writes are
        // synchronous, so ref identity tells whether the graph changed.
        const before = currentGraphRef.current
        log.undo()
        return currentGraphRef.current !== before
    }, [log])

    const redo = useCallback((): boolean => {
        const before = currentGraphRef.current
        log.redo()
        return currentGraphRef.current !== before
    }, [log])

    const getGraph = useCallback((): Graph => currentGraphRef.current, [])

    const clearHistory = useCallback(() => {
        log.clear()
        gestureStartGraph.current = null
        isMerging.current = false
        log.markSavePoint()
    }, [log])

    const markSaved = useCallback(() => {
        log.markSavePoint()
    }, [log])

    return {
        graph,
        updateGraph,
        setGraph,
        setGraphQuietly,
        undo,
        redo,
        getGraph,
        clearHistory,
        markSaved,
        actionLog: log,
    }
}
