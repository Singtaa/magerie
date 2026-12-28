// useClipboard - Copy/paste logic for node graph nodes and connections
//
// Uses NodePackage as the canonical clipboard format. This is the SAME format
// used by chat link sending and (eventually) cloud document save — one clipboard,
// one format, one set of translation functions. This means a Cmd+V in the chat
// input can consume the same clipboard entry as a Cmd+V on the canvas.
//
// The module-level storage is a single NodePackage that survives component
// remounts (e.g., when entering/exiting subgraphs triggers a documentKey change).
// External clipboard changes (Cmd+C in another app) invalidate the stored
// package via magerie.getClipboardChangeCount().
//
// Reference identity is load-bearing: getClipboardPackage() returns the same
// NodePackage object on every call until a new copy or external clipboard
// change replaces it. (The chat client that deduped pastes by that identity
// is deleted; keep the contract anyway, since a caller comparing packages by
// reference would otherwise see every read as new.)

import { useCallback } from "react"
import type { GraphNode, Connection } from "../types"
import type { NodePackage, CarriedAssets, AssetCarrySource, AssetCarryDestination } from "../../document"
import { packageFromNodes, importPackage, carryNodeAssets, landCarriedAssets } from "../../document"
import { registerSuiteGlobal } from "../../utils"
import { embeddedMediaPath, embeddedMediaKey } from "../../video"
import type { PasteResult, UseClipboardOptions, UseClipboardResult } from "./types"

/** Paste offset applied to each copy/paste so pasted nodes don't overlap the source */
const PASTE_OFFSET = 30

// Module-level clipboard storage so it survives component remounts
// (e.g., when entering/exiting subgraphs triggers a documentKey change).
let sharedClipboardPackage: NodePackage | null = null
let sharedClipboardChangeCount: number = -1
/** The bytes the package's `assets/` refs name, read at copy time from the
 *  source document, which may be closed by the time of the paste (#707). A
 *  large one (a video) is a file in the OS video cache instead, written out
 *  on a worker: JS never holds it. */
let sharedClipboardAssets: CarriedAssets | null = null

/** The video cache keys of the files the node clipboard holds: a cache trim
 *  keeps them, or a paste into another document finds its bytes gone. */
export function clipboardHeldMediaKeys(): string[] {
    return [...(sharedClipboardAssets?.files.values() ?? [])].map(f => embeddedMediaKey(f.hash))
}

/**
 * Get the currently stored NodePackage from the clipboard, or null if empty
 * or invalidated by an external Cmd+C.
 *
 * Exposed so other features (chat Cmd+V → link token insertion, drag-pill-to-
 * board, etc.) can consume the same clipboard as canvas paste.
 */
export function getClipboardPackage(): NodePackage | null {
    if (!sharedClipboardPackage) return null
    if (typeof magerie.getClipboardChangeCount === "function") {
        const currentCount = magerie.getClipboardChangeCount()
        if (sharedClipboardChangeCount >= 0 && currentCount !== sharedClipboardChangeCount) {
            return null
        }
    }
    return sharedClipboardPackage
}

const packageListeners = new Set<() => void>()

/** Calls `fn` after a copy replaces the package, or a clear drops it. A copy
 *  made outside the board is not heard: getClipboardPackage finds it out on
 *  the next read. Returns the unsubscribe. */
export function onClipboardPackageChange(fn: () => void): () => void {
    packageListeners.add(fn)
    return () => { packageListeners.delete(fn) }
}

function notePackageChanged(): void {
    for (const fn of [...packageListeners]) fn()
}

/** Clear the internal clipboard. Useful for tests and explicit reset. */
export function clearClipboardPackage(): void {
    sharedClipboardPackage = null
    sharedClipboardAssets = null
    sharedClipboardChangeCount = -1
    notePackageChanged()
}

// Module-level by design (a copy survives remounts, so paste works across a
// subgraph enter/exit), so a suite that copies leaves it: a later paste then
// lands the leftover package before its own clipboard source (#597).
registerSuiteGlobal("node clipboard", {
    capture: () => sharedClipboardPackage,
    restore: () => clearClipboardPackage(),
    describe: pkg => pkg !== null,
})

export function useClipboard(options: UseClipboardOptions): UseClipboardResult {
    const { nodes, connections, selectedNodeIdsRef, documentRef, onCopied, frameClipboard } = options

    const copySelectedNodes = useCallback(() => {
        const selectedNodeIds = selectedNodeIdsRef.current
        if (selectedNodeIds.size === 0) return

        const pkg = packageFromNodes({
            nodes,
            connections,
            selectedNodeIds: new Set(selectedNodeIds),
        })
        if (pkg.nodes.length === 0) return

        sharedClipboardPackage = pkg
        // One clipboard: the member copy before this one is gone (#1008).
        frameClipboard.nodesCopied()
        const sourceDoc = documentRef?.current ?? null
        sharedClipboardAssets = sourceDoc ? carryNodeAssets(pkg.nodes, sourceDoc, embeddedMediaPath) : null

        // Write an empty string to the system clipboard. This suppresses the
        // native OS-level Cmd+V paste (which fires before our JS keydown
        // handler on macOS via the Edit → Paste menu item) from inserting
        // stale text when the user pastes nodes into the chat input. If the
        // user Cmd+C's text in another app afterward, the change count detects
        // the switch and falls back to normal text paste behavior.
        if (typeof magerie.copyToClipboard === "function") {
            magerie.copyToClipboard("")
        }

        // Record system clipboard state so we can detect external changes
        if (typeof magerie.getClipboardChangeCount === "function") {
            sharedClipboardChangeCount = magerie.getClipboardChangeCount()
        }
        onCopied?.(pkg)
        notePackageChanged()
    }, [nodes, connections, selectedNodeIdsRef, documentRef, onCopied, frameClipboard])

    const pasteFromClipboard = useCallback((): PasteResult | null => {
        const pkg = getClipboardPackage()
        if (!pkg || pkg.nodes.length === 0) return null

        // Preserve the existing 30px paste offset behavior. importPackage's
        // dropPosition translates nodes so the package's top-left lands at that
        // world coord — we want top-left + 30 so pasted nodes appear slightly
        // offset from the source.
        const minX = Math.min(...pkg.nodes.map(n => n.x))
        const minY = Math.min(...pkg.nodes.map(n => n.y))

        const result = importPackage(pkg, {
            dropPosition: { x: minX + PASTE_OFFSET, y: minY + PASTE_OFFSET },
        })
        // Into another document: the refs name the source's blobs, so the
        // carried bytes land here first (a no-op back in the source). A
        // carried file lands on a worker: `ready` says when.
        const dest = documentRef?.current ?? null
        const ready = dest && sharedClipboardAssets ? landCarriedAssets(result.nodes, sharedClipboardAssets, dest).ready : null

        return {
            nodes: result.nodes,
            connections: result.connections,
            idMap: result.idMap,
            cloneIdMap: result.cloneIdMap,
            layerIdMaps: result.layerIdMaps,
            frameIds: result.frameIds,
            source: pkg,
            ...(ready ? { ready } : {}),
        }
    }, [documentRef])

    return { copySelectedNodes, pasteFromClipboard }
}
