// No paint lands on pixels that have not loaded (#935). A saved Image layer
// whose read failed stays staged (`canvasDataAssetId:<layer>`), and a
// flipbook frame's bytes stay parked. Painted over, the save would either
// store the strokes over the art or, by the bake's tripwire
// (keepUnloadedCanvas in app/paintPersistence), drop the strokes. So the read
// is tried again when paint would land, and while it still fails the stroke
// is refused and the person is told why.

import { useRef, useState } from "react"
import type { GraphNode } from "../types"
import { adoptSavedLayer, savedLayersPhrase, unreadMessage } from "../../nodes"
import { getFlipbookSessions, hasPendingFlipbookFrameBytes } from "../../canvas"

type GetState = <T = unknown>(nodeId: string, key: string) => T | undefined

/**
 * Reads an Image node's saved layers still staged for its executor (a
 * reopen, a paste, an eviction) now, on this thread, and adopts each that
 * reads as the executor would. Runs before a paint session exists, which
 * then seeds from them: a session made before the executor's read seeded
 * those layers EMPTY, and its first stroke dropped their art. The names of
 * the layers that could not be read.
 */
export function settleStagedLayers(
    node: GraphNode | undefined,
    getState: GetState | undefined,
    setState: (key: string, value: unknown) => void,
    readAsset: (ref: string) => ArrayBuffer | null,
): string[] {
    if (node?.type !== "image") return []
    const layers = (node.params as { layers?: ReadonlyArray<{ id: string; name: string }> } | undefined)?.layers ?? []
    const unread: string[] = []
    for (const layer of layers) {
        const ref = getState?.<string>(node.id, `canvasDataAssetId:${layer.id}`)
        if (!ref) continue
        const bytes = readAsset(ref)
        const read = bytes ? magerie.gpu?.loadImageFromBytes(bytes) : undefined
        if (!read) {
            unread.push(layer.name)
            continue
        }
        adoptSavedLayer(setState, layer.id, read.textureId)
        // The state holds its own retain.
        magerie.gpu?.releaseTexture(read.textureId)
        // A board with no pipeline to write to leaves it staged.
        if (getState?.<string>(node.id, `canvasDataAssetId:${layer.id}`)) unread.push(layer.name)
    }
    return unread
}

export interface UnloadedArtGate {
    /** The node's staged saved layers, read before a paint session exists;
     *  the names of those still unread. No session may take edits then. */
    settle(node: GraphNode | undefined): string[]
    /** True when a stroke must not land on the node, after saying why: an
     *  Image layer read again now still fails, or the flipbook's active
     *  frame stayed parked when the stroke began (settleFlipbookFrameLoads). */
    refuses(node: GraphNode): boolean
}

/** Stable. State writes are mirrored to instances, as a stroke's are. */
export function useUnloadedArtGate(refs: {
    getState: { current: GetState | undefined }
    register: { current: ((nodeId: string, textureId: string, stateKey?: string) => void) | undefined }
    clear: { current: ((nodeId: string, stateKey?: string) => void) | undefined }
    docContext: { current: { readAsset: (ref: string) => ArrayBuffer | null } | null }
}, onPaintRefused: ((message: string) => void) | undefined): UnloadedArtGate {
    const refusedRef = useRef(onPaintRefused)
    refusedRef.current = onPaintRefused
    const [gate] = useState<UnloadedArtGate>(() => {
        const settle = (node: GraphNode | undefined): string[] => node ? settleStagedLayers(node, refs.getState.current, (key, value) => {
            if (value === undefined) refs.clear.current?.(node.id, key)
            else refs.register.current?.(node.id, value as string, key)
        }, ref => refs.docContext.current?.readAsset(ref) ?? null) : []
        const why = (node: GraphNode): string | undefined => {
            if (node.type === "flipbook") {
                const frameId = getFlipbookSessions(node.id)?.activeFrameId
                if (!frameId || !hasPendingFlipbookFrameBytes(node.id, frameId)) return undefined
                const frames = (node.params as { frames?: ReadonlyArray<{ id: string }> } | undefined)?.frames ?? []
                return unreadMessage(`frame ${frames.findIndex(f => f.id === frameId) + 1}`)
            }
            const unread = settle(node)
            return unread.length > 0 ? unreadMessage(savedLayersPhrase(unread)) : undefined
        }
        return {
            settle,
            refuses: (node) => {
                const message = why(node)
                if (message) refusedRef.current?.(message)
                return !!message
            },
        }
    })
    return gate
}
