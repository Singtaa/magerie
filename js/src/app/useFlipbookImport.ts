// Import Frames: each entry of the wired imageArray to PNG bytes, parked in
// the load hydration seam, then params.frames REPLACED in one undoable
// action; the flipbook sync decodes them as a document load does.
// autoImportFlipbookIfPristine is SILENT and only fills a flipbook with no
// user content, adopting the array's dims; the explicit button alerts and
// always replaces, crop/padding a dims mismatch.
//
// Undo: the replaced frames' sessions stay LIVE, so undo restores them with
// their pixels.

import { useCallback } from "react"
import { materializeImageArrayFrame, releaseMaterializedFrame } from "../image-array"
import type { ImageArrayDesc } from "../image-array"
import { generateFrameId } from "../nodes"
import {
    setPendingFlipbookFrameBytes, bumpFlipbookRevision,
    isFlipbookContentPristine, releaseFlipbookEntry,
} from "../canvas"
import type { FlipbookFrame, FlipbookParams } from "../video"
import type { UseFlipbookImportOptions, UseFlipbookImportResult } from "./types"

export function useFlipbookImport(options: UseFlipbookImportOptions): UseFlipbookImportResult {
    const { graphRef, dispatchGraphActionRef, docHandleRef, pipelineEngine } = options

    const readWiredDescriptor = useCallback((nodeId: string): ImageArrayDesc | null => {
        const graph = graphRef.current
        const conn = graph.connections.find(c => c.toNodeId === nodeId && c.toPortId.includes("in-frames"))
        if (!conn) return null
        const upstreamOut = pipelineEngine?.getNodeOutput(conn.fromNodeId, conn.fromPortId)
        return upstreamOut?.type === "imageArray" ? upstreamOut.descriptor : null
    }, [graphRef, pipelineEngine])

    /** ONE action: sequential paramChanges let the session store rebuild
     *  mid-sequence at stale dims. Silent: callers own the messaging. */
    const importDescriptor = useCallback((nodeId: string, desc: ImageArrayDesc, dims: { width: number; height: number }): boolean => {
        const handle = docHandleRef.current
        if (!handle) return false
        const gpu = magerie.gpu
        const readAsset = (ref: string) => handle.readAsset(ref)
        const newFrames: FlipbookFrame[] = []
        let skipped = 0
        for (const entry of desc.frames) {
            // Hydration decodes any image format, so asset bytes go as they are.
            let bytes: ArrayBuffer | null = entry.assetRef ? readAsset(entry.assetRef) : null
            if (!bytes && gpu?.encodeTextureToPng) {
                const mat = materializeImageArrayFrame(entry, { readAsset, gpu })
                if (mat) {
                    const encoded = gpu.encodeTextureToPng(mat.textureId)
                    releaseMaterializedFrame(mat, gpu)
                    if (encoded) bytes = new Uint8Array(encoded).slice().buffer
                }
            }
            if (!bytes) { skipped++; continue }
            const frameId = generateFrameId()
            setPendingFlipbookFrameBytes(nodeId, frameId, bytes)
            newFrames.push({ id: frameId, hold: entry.hold && entry.hold > 1 ? entry.hold : 1 })
        }
        if (newFrames.length === 0) return false
        if (skipped > 0) console.warn(`[FlipbookImport] ${skipped} frame(s) could not be read and were skipped`)

        bumpFlipbookRevision(nodeId)
        dispatchGraphActionRef.current?.({
            type: "importFlipbookFrames", nodeId, frames: newFrames,
            width: dims.width, height: dims.height,
            importedSourceRevision: desc.revision ?? 0,
        })
        return true
    }, [dispatchGraphActionRef, docHandleRef])

    const handleFlipbookImportFromNode = useCallback((nodeId: string) => {
        const graph = graphRef.current
        const node = graph.nodes.find(n => n.id === nodeId)
        if (!node) return
        const params = node.params as unknown as FlipbookParams

        const conn = graph.connections.find(c => c.toNodeId === nodeId && c.toPortId.includes("in-frames"))
        if (!conn) {
            magerie.dialog.showAlert({ title: "Nothing to Import", message: "Connect an image array to the Frames input.", buttons: ["OK"] }, () => {})
            return
        }
        const desc = readWiredDescriptor(nodeId)
        if (!desc || desc.frames.length === 0) {
            magerie.dialog.showAlert({ title: "Nothing to Import", message: "The connected source has no frames yet.", buttons: ["OK"] }, () => {})
            return
        }
        if (!docHandleRef.current) {
            magerie.dialog.showAlert({ title: "Import Failed", message: "No document open.", buttons: ["OK"] }, () => {})
            return
        }
        if (desc.width !== (params.width || 1024) || desc.height !== (params.height || 1024)) {
            console.warn(`[FlipbookImport] array is ${desc.width}x${desc.height} but the flipbook canvas is ${params.width}x${params.height}; frames will crop/pad top-left`)
        }
        if (!importDescriptor(nodeId, desc, { width: params.width || 1024, height: params.height || 1024 })) {
            magerie.dialog.showAlert({ title: "Import Failed", message: "No frame could be read from the source.", buttons: ["OK"] }, () => {})
        }
    }, [graphRef, docHandleRef, readWiredDescriptor, importDescriptor])

    const autoImportFlipbookIfPristine = useCallback((nodeId: string, desc?: ImageArrayDesc) => {
        const graph = graphRef.current
        const node = graph.nodes.find(n => n.id === nodeId)
        if (!node || node.type !== "flipbook") return
        const params = node.params as unknown as FlipbookParams
        if (!isFlipbookContentPristine(nodeId, params.frames ?? [])) return
        const resolved = desc ?? readWiredDescriptor(nodeId)
        if (!resolved || resolved.frames.length === 0) return

        // Nothing to lose: adopt the array's dims.
        const adoptW = resolved.width || (params.width || 1024)
        const adoptH = resolved.height || (params.height || 1024)
        if (adoptW !== (params.width || 1024) || adoptH !== (params.height || 1024)) {
            releaseFlipbookEntry(nodeId)
        }
        importDescriptor(nodeId, resolved, { width: adoptW, height: adoptH })
    }, [graphRef, readWiredDescriptor, importDescriptor])

    /** With the fresh descriptor: the baker's cached output is still pre-bake. */
    const autoImportDownstreamFlipbooks = useCallback((bakerNodeId: string, desc: ImageArrayDesc) => {
        for (const c of graphRef.current.connections) {
            if (c.fromNodeId === bakerNodeId && c.toPortId.includes("in-frames")) {
                autoImportFlipbookIfPristine(c.toNodeId, desc)
            }
        }
    }, [graphRef, autoImportFlipbookIfPristine])

    return { handleFlipbookImportFromNode, autoImportFlipbookIfPristine, autoImportDownstreamFlipbooks }
}
