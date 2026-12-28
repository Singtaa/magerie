// usePaintSessionAdoption: a board taking a paint session it does not hold
// into its view (usePainting's seam with the paint-session directory).
//
// A node's session may be a zombie (the node was deleted and is kept for
// undo), handed (a previous board of the same document unmounted), or with
// the eviction policy (pushed past the delete depth and not written yet).
// The directory (canvas/paintSessionDirectory) holds it in every case, and
// acquirePaintEntry makes it live again. A paint adopts it through
// ensureNativeSession before minting one; an undo step adopts it through
// resolveSession, which never mints: a step only walks pixels it made.

import { useCallback } from "react"
import type { MutableRefObject } from "react"
import type { Layer } from "../../nodes"
import type { GraphNode } from "../types"
import { acquirePaintEntry, registerPaintSession } from "../../canvas"
import type { PaintSessionEntry } from "../../canvas"
import type { UsePaintSessionAdoptionOptions, UsePaintSessionAdoptionResult } from "./types"

export function usePaintSessionAdoption(options: UsePaintSessionAdoptionOptions): UsePaintSessionAdoptionResult {
    const { nativeSessionsRef, latestNodesRef, readCurrentLayers, syncNativeLayersForNodeRef } = options

    const adoptParkedSession = useCallback((rawNodeId: string): PaintSessionEntry | undefined => {
        const got = acquirePaintEntry(rawNodeId)
        if (!got) return undefined
        nativeSessionsRef.current.set(rawNodeId, got.entry)
        registerPaintSession(rawNodeId, got.entry.session)
        const cur = readCurrentLayers(rawNodeId)
        syncNativeLayersForNodeRef.current(rawNodeId, cur.layers, cur.activeId)
        return got.entry
    }, [nativeSessionsRef, readCurrentLayers, syncNativeLayersForNodeRef])

    const resolveSession = useCallback((rawNodeId: string): PaintSessionEntry | undefined => {
        const live = nativeSessionsRef.current.get(rawNodeId)
        if (live) return live
        const node = latestNodesRef.current.find(n => n.id === rawNodeId)
        if (!node || node.type === "flipbook") return undefined
        return adoptParkedSession(rawNodeId)
    }, [nativeSessionsRef, latestNodesRef, adoptParkedSession])

    return { adoptParkedSession, resolveSession }
}
