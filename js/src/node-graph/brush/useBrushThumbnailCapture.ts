// Cache the brush thumbnail as a PNG asset in the doc's blobstore whenever the
// user records a new preview stroke. Lets BrushPicker / Omni Assets grid
// render the brush without re-running the live pipeline, and the cached PNG
// travels with the brush across docs (clone, MAL bundle, etc.). Captures only
// when the previewStroke value actually changes; debounced 600ms so the
// auto-preview's throttled regen has time to settle.

import { useEffect, useRef, type MutableRefObject, type RefObject } from "react"
import { assetRefFor } from "../../assets"
import { generateAssetId } from "../../document"
import type { BrushNodeParams } from "../../document"
import { useDocumentOptional } from "../../context"
import type { ChangePhase } from "../../utils"
import type { NativeSessionEntry } from "../hooks/usePainting"

export interface UseBrushThumbnailCaptureArgs {
    nodeId: string
    previewStroke: BrushNodeParams["previewStroke"]
    nativeSessionsRef?: RefObject<Map<string, NativeSessionEntry>>
    /** A slider drag in flight: the capture reschedules past it. */
    lastInterimAtRef: MutableRefObject<number>
    /** What the node shows: captured first. */
    displayedTextureRef: MutableRefObject<string | undefined>
    autoPreviewTextureRef: MutableRefObject<string | null>
    onParamChangeRef: MutableRefObject<
        ((nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase, transient?: boolean, dirties?: boolean) => void) | undefined
    >
}

export function useBrushThumbnailCapture(args: UseBrushThumbnailCaptureArgs): void {
    const { nodeId, previewStroke, nativeSessionsRef, lastInterimAtRef, displayedTextureRef, autoPreviewTextureRef, onParamChangeRef } = args
    // `doc?.handle` lives in the deps so a doc switch (or close) during the
    // 600ms window cancels the pending timer. Without this, the closure would
    // fire stageAsset against a stale / closed handle and dispatch a
    // paramChange to a node that may be gone.
    const doc = useDocumentOptional()
    const lastCapturedStrokeRef = useRef<string | null>(null)
    const handle = doc?.handle ?? null
    useEffect(() => {
        const stroke = previewStroke
        if (!stroke || !stroke.points || stroke.points.length < 2) return
        if (!handle) return
        // JSON identity is the cheapest stable signal: we re-capture only
        // when the user finishes a new stroke, not on unrelated re-renders.
        const strokeKey = JSON.stringify(stroke)
        if (strokeKey === lastCapturedStrokeRef.current) return

        // The capture does a synchronous GPU readback + PNG encode + disk
        // write, easily 100–300 ms on a 1024² preview. If it fires while
        // the user is mid-stroke, those ms land on the input-event main
        // thread and the next stroke stutters. Gate on `isActive`
        // and reschedule (rather than skip) so the capture still happens
        // exactly once per recorded stroke, just deferred past the active
        // gesture.
        const TICK = 600
        let timer: ReturnType<typeof setTimeout> | null = null
        const fire = () => {
            timer = null
            const session = nativeSessionsRef?.current?.get(nodeId)?.session
            const draggingControl = Date.now() - lastInterimAtRef.current < TICK
            if (session?.isActive || draggingControl) {
                // Active stroke OR an in-flight slider drag: try again after
                // the next tick. The timer is per-stroke (lastCapturedStrokeRef
                // gates duplicates), so this can poll without piling up.
                // Without the drag half, the capture's 100-300 ms landed in the
                // middle of a slider gesture (H1.5).
                timer = setTimeout(fire, TICK)
                return
            }
            // What the user sees at fire time: after a stroke, its composite.
            const texId = [displayedTextureRef.current, autoPreviewTextureRef.current].find(id => id && magerie.gpu?.hasTexture?.(id))
            if (!texId) return
            const png = magerie.gpu?.encodeTextureToPng?.(texId)
            if (!png || png.byteLength === 0) return

            const assetId = generateAssetId("thumbnail", "png")
            // Slice into a fresh ArrayBuffer (Uint8Array.buffer can be a
            // SharedArrayBuffer in some runtimes; stageAsset wants ArrayBuffer).
            const buf = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer
            // Staged like any embed (#1081): the file on disk does not change
            // until a save, which moves in only the thumbnail its graph names.
            handle.stageAsset(assetId, "thumbnail", buf)
            // The previous thumbnail stays: the saved file's manifest may
            // still name it, and deleting it here commits at once, so a crash
            // or a quit without saving reopened the brush without it (#791).
            // The save's GC drops it with the manifest that stops naming it,
            // in one transaction.
            lastCapturedStrokeRef.current = strokeKey
            // Quiet CONTENT write (#546): the thumbnail ref must persist (it
            // names a blobstore asset we just wrote) but it is not its own
            // undo step - as an undoable entry it was a dead Cmd+Z press that
            // helped corrupt the stack. transient + dirties = apply to the
            // graph, skip the action log, keep the save point honest.
            onParamChangeRef.current?.(nodeId, "previewThumbnail", assetRefFor(assetId), "commit", true, true)
        }
        timer = setTimeout(fire, TICK)
        return () => { if (timer) clearTimeout(timer) }
    // nativeSessionsRef changes identity rarely. The two signals we want
    // to react to are `previewStroke` (a fresh stroke to capture) and
    // `handle` (doc switched / closed: cancel the pending capture).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [previewStroke, nodeId, handle])
}
