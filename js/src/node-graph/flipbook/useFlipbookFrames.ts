// Wires the flipbook session store (canvas/flipbookSessions.ts) into the graph:
//   - Hydration: a store and a canvas per frame, parked PNG bytes decoded
//     onto them, and the ACTIVE frame's session registered under the node id
//     so every paint tool works on it unchanged. A reopened document's frame
//     is read and decoded on a worker; its canvas is made when it lands.
//   - Flips write params.activeFrame through `flipbookOp`, no undo entry
//     (like layer selection).
//   - Frame ops are ActionLog actions in `node:<id>` scope that park and
//     revive frames, so undo restores a deleted frame's pixels.
//   - The frame ACTIVATOR: undoing a stroke made on another frame flips to
//     it first.

import { useCallback, useEffect, useRef } from "react"
import { isEmbeddedAssetRef } from "../../assets"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { ActionLog, Action } from "../../actions"
import type { GraphNode, NodeGraphAction } from "../types"
import type { FlipbookFrame, FlipbookParams } from "../../video"
import { createDefaultFrame, FLIPBOOK_MAX_HOLD } from "../../nodes"
import { createGraphNode } from "../nodeFactory"
import { computeFitRatioSize } from "../imageContainTransform"
import { useDocumentOptional } from "../../context"
import {
    ensureFlipbookSessions,
    ensureFlipbookFrame,
    getFlipbookFrame,
    getFlipbookSessions,
    activateFlipbookFrame,
    parkFlipbookFrame,
    copyFlipbookFramePixels,
    bumpFlipbookRevision,
    notifyFlipbookFrameReady,
    peekPendingFlipbookFrameBytes,
    hasPendingFlipbookFrameBytes,
    dropPendingFlipbookFrameBytes,
    setFlipbookFrameActivator,
    writeFramePixels,
    flipbookFrameLoadState,
    startFlipbookFrameLoad,
    takeLandedFlipbookFrame,
    cancelFlipbookFrameLoad,
    setFlipbookFrameLoadSettler,
    pendingFlipbookFrameLoads,
} from "../../canvas"
import type { LandedFrame } from "../../canvas"
import { invalidateOnionGhosts, invalidateAllOnionGhosts } from "./flipbookOnion"
import type { NativeSessionEntry } from "../hooks/usePainting"
import type { FlipbookAction } from "../types"

export interface UseFlipbookFramesOptions {
    latestNodesRef: MutableRefObject<GraphNode[]>
    /** The ACTIVE frame's entry lives here, so stroke routing is unchanged. */
    nativeSessionsRef: MutableRefObject<Map<string, NativeSessionEntry>>
    actionLog: ActionLog
    /** A snapshot goes to setNodes and a `flipbookOp` upward, which updates
     *  the graph with no snapshot history entry: the ActionLog entry owns it. */
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    emitAction: (action: NodeGraphAction) => void
    /** True while pixels float (Transform or V-drag): flips and frame ops are
     *  blocked, since a flip would land the float on another frame with no
     *  undo record, and an op would wipe the redo. */
    isPixelFloatActiveRef?: MutableRefObject<() => boolean>
    bumpNodeZOrder?: (ids: Iterable<string>) => void
    selectNodes?: (ids: string[]) => void
    /** A miss decodes the source's params.assetRef instead. */
    getNodeOutputTexture?: (nodeId: string) => string | undefined
    /** Frames read on a worker landed after the sync that started them: the
     *  caller re-renders, as it does when syncFlipbookNodes returns true. */
    onFramesLanded?: () => void
}

export interface UseFlipbookFramesResult {
    handleFlipbookAction: (nodeId: string, action: FlipbookAction) => void
    /** True when it hydrated or re-registered something: the caller must
     *  re-render, since slots resolved their texture before this ran
     *  (else a reopened flipbook shows blank until something re-renders). */
    syncFlipbookNodes: (nodes: ReadonlyArray<GraphNode>) => boolean
}

let nextFlipbookActionId = 1

function flipbookParamsOf(node: GraphNode): FlipbookParams | null {
    if (node.type !== "flipbook") return null
    return (node.params ?? {}) as unknown as FlipbookParams
}

function clampIndex(i: number, len: number): number {
    return Math.max(0, Math.min(len - 1, i))
}

export function useFlipbookFrames(options: UseFlipbookFramesOptions): UseFlipbookFramesResult {
    const { latestNodesRef, nativeSessionsRef, actionLog, setNodes, emitAction, isPixelFloatActiveRef, bumpNodeZOrder, selectNodes, getNodeOutputTexture, onFramesLanded } = options
    const docContext = useDocumentOptional()

    const emitActionRef = useRef(emitAction)
    emitActionRef.current = emitAction

    const applyFlipbookSnapshot = useCallback((nodeId: string, frames: FlipbookFrame[], activeFrame: number) => {
        setNodes(prev => {
            const next = prev.map(n =>
                n.id === nodeId
                    ? { ...n, params: { ...n.params, frames: [...frames], activeFrame } }
                    : n,
            )
            latestNodesRef.current = next
            return next
        })
        emitActionRef.current({ type: "flipbookOp", nodeId, frames: [...frames], activeFrame })
    }, [setNodes, latestNodesRef])

    const applySnapshotRef = useRef(applyFlipbookSnapshot)
    applySnapshotRef.current = applyFlipbookSnapshot

    /** In paintSessionRegistry and nativeSessionsRef. The "" alias maps the
     *  single-layer path onto the frame's paint layer. */
    const registerActiveFrame = useCallback((nodeId: string, frameId: string): boolean => {
        const entry = activateFlipbookFrame(nodeId, frameId)
        if (!entry) return false
        nativeSessionsRef.current.set(nodeId, {
            session: entry.session,
            layerMap: new Map<string, string>([["", entry.layerId]]),
        })
        return true
    }, [nativeSessionsRef])

    /** Parked bytes are CONSUMED only after a successful write; until then
     *  the save-side tripwire protects them. A frame a worker read and
     *  decoded (flipbookFrameLoads) is written from that; otherwise it is
     *  read here, and a load still running is let go. */
    const hydrateFramePixels = useCallback((nodeId: string, frameId: string): boolean => {
        const entry = getFlipbookFrame(nodeId, frameId)
        if (!entry) return false
        if (typeof magerie === "undefined" || !magerie.gpu) return false
        let decoded: LandedFrame | undefined = takeLandedFlipbookFrame(nodeId, frameId)
        if (!decoded) {
            cancelFlipbookFrameLoad(nodeId, frameId)
            const bytes = peekPendingFlipbookFrameBytes(nodeId, frameId)
            if (!bytes) return false
            decoded = magerie.gpu.loadImageFromBytes(bytes) ?? undefined
        }
        if (!decoded) {
            console.error(`hydrateFramePixels: decode failed for ${nodeId}/${frameId}; bytes stay parked`)
            return false
        }
        const store = getFlipbookSessions(nodeId)
        const written = writeFramePixels(entry, decoded.textureId, decoded.width, decoded.height,
                                         store?.width ?? decoded.width, store?.height ?? decoded.height)
        magerie.gpu.releaseTexture(decoded.textureId)
        if (!written) {
            // Bytes stay PARKED, so a blank session can never bake over the
            // asset. Loud, or frames stay blank unexplained.
            console.error(`hydrateFramePixels: write failed for ${nodeId}/${frameId}; bytes stay parked`)
            return false
        }
        dropPendingFlipbookFrameBytes(nodeId, frameId)
        // No new texture id, the onion cache's only dirty signal.
        invalidateOnionGhosts(nodeId, frameId)
        // A filter fed this Flipbook may have looked for the frame before it
        // landed (the preview's kept still).
        notifyFlipbookFrameReady(nodeId)
        return true
    }, [])

    const onFramesLandedRef = useRef(onFramesLanded)
    onFramesLandedRef.current = onFramesLanded
    const syncNodesRef = useRef<(nodes: ReadonlyArray<GraphNode>) => boolean>(() => false)
    const onFrameLoadSettled = useCallback((): void => {
        if (syncNodesRef.current(latestNodesRef.current)) onFramesLandedRef.current?.()
    }, [latestNodesRef])

    /** `settle`: that frame (every frame of the node, without `frameId`) is
     *  hydrated now, on this thread, even while a worker is reading it (a
     *  stroke or a frame op is about to touch it). */
    const syncFlipbookNodes = useCallback((nodes: ReadonlyArray<GraphNode>, settle?: { nodeId: string; frameId?: string }): boolean => {
        if (typeof magerie === "undefined" || !magerie.canvas) return false
        let changed = false
        for (const node of nodes) {
            const params = flipbookParamsOf(node)
            if (!params) continue
            const frames = params.frames ?? []
            if (frames.length === 0) continue
            const store = ensureFlipbookSessions(
                node.id,
                params.width || 1024,
                params.height || 1024,
            )
            if (!store) continue
            // A baked node's fresh store takes the bake revision, so an
            // untouched reload reads fresh.
            if (store.frames.size === 0 && store.contentRevision === 0 && (params.bakeRevision ?? 0) > 0) {
                store.contentRevision = params.bakeRevision
            }
            for (const frame of frames) {
                const settling = settle?.nodeId === node.id && (settle.frameId === undefined || settle.frameId === frame.id)
                const load = flipbookFrameLoadState(node.id, frame.id)
                if (getFlipbookFrame(node.id, frame.id)) {
                    // Made while its pixels were loading: they land here. A
                    // settle reads them again after a failed read (#935).
                    const retry = settling && (load === "loading" || hasPendingFlipbookFrameBytes(node.id, frame.id))
                    if ((load === "settled" || retry) && hydrateFramePixels(node.id, frame.id)) changed = true
                    continue
                }
                // A frame in the document is read on a worker, and its
                // canvas made when it lands: never blank in the meantime.
                if (!settling) {
                    if (load === "loading") continue
                    if (load === "none" && startFlipbookFrameLoad(node.id, frame.id, onFrameLoadSettled)) continue
                }
                if (ensureFlipbookFrame(node.id, frame.id)) {
                    hydrateFramePixels(node.id, frame.id)
                    changed = true
                }
            }
            const activeIdx = clampIndex(params.activeFrame ?? 0, frames.length)
            const activeId = frames[activeIdx]?.id
            // Not while it loads: activating would make its canvas blank.
            if (activeId && getFlipbookFrame(node.id, activeId) && (store.activeFrameId !== activeId || !nativeSessionsRef.current.has(node.id))) {
                if (registerActiveFrame(node.id, activeId)) changed = true
            }
        }
        return changed
    }, [hydrateFramePixels, registerActiveFrame, nativeSessionsRef, onFrameLoadSettled])
    syncNodesRef.current = syncFlipbookNodes

    /** The one flip path, no undo entry. Blocked while pixels float: the
     *  registered session must not change under them. */
    const flipToFrame = useCallback((nodeId: string, index: number): void => {
        if (isPixelFloatActiveRef?.current()) return
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        const params = node ? flipbookParamsOf(node) : null
        if (!node || !params) return
        const frames = params.frames ?? []
        if (frames.length === 0) return
        const idx = clampIndex(index, frames.length)
        const frameId = frames[idx].id
        if (!registerActiveFrame(nodeId, frameId)) return
        if ((params.activeFrame ?? 0) !== idx) {
            applySnapshotRef.current(nodeId, [...frames], idx)
        }
    }, [latestNodesRef, registerActiveFrame, isPixelFloatActiveRef])

    // A doc switch recycles texture ids: drop every onion ghost.
    useEffect(() => {
        invalidateAllOnionGhosts()
    }, [])

    useEffect(() => {
        setFlipbookFrameActivator((nodeId, frameId) => {
            const node = latestNodesRef.current.find(n => n.id === nodeId)
            const params = node ? flipbookParamsOf(node) : null
            if (!params) return
            const idx = (params.frames ?? []).findIndex(f => f.id === frameId)
            if (idx >= 0) flipToFrame(nodeId, idx)
        })
        return () => setFlipbookFrameActivator(null)
    }, [flipToFrame, latestNodesRef])

    useEffect(() => {
        setFlipbookFrameLoadSettler((nodeId) => {
            const node = latestNodesRef.current.find(n => n.id === nodeId)
            const params = node ? flipbookParamsOf(node) : null
            const frames = params?.frames ?? []
            if (!node || !params || frames.length === 0) return
            const activeId = frames[clampIndex(params.activeFrame ?? 0, frames.length)]?.id
            if (activeId && syncFlipbookNodes([node], { nodeId, frameId: activeId })) onFramesLandedRef.current?.()
        })
        return () => setFlipbookFrameLoadSettler(null)
    }, [syncFlipbookNodes, latestNodesRef])

    const handleFlipbookAction = useCallback((nodeId: string, action: FlipbookAction): void => {
        // Every flip and frame op funnels through here.
        if (isPixelFloatActiveRef?.current()) return
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        const params = node ? flipbookParamsOf(node) : null
        if (!node || !params) return
        // An op copies, parks or shows frames: none of them may still be loading.
        if (pendingFlipbookFrameLoads(nodeId).length > 0 && syncFlipbookNodes([node], { nodeId })) onFramesLandedRef.current?.()
        const beforeFrames = [...(params.frames ?? [])]
        const beforeActive = clampIndex(params.activeFrame ?? 0, Math.max(1, beforeFrames.length))

        switch (action.type) {
            case "selectFrame": {
                flipToFrame(nodeId, action.index)
                return
            }

            case "addFrame": {
                if (beforeFrames.length === 0) return
                if (action.implicit && actionLog.canRedo) return
                const anchorIdx = action.afterFrameId
                    ? Math.max(0, beforeFrames.findIndex(f => f.id === action.afterFrameId))
                    : beforeActive
                const srcFrameId = beforeFrames[anchorIdx]?.id
                const duplicate = action.mode
                    ? action.mode === "duplicate"
                    : params.newFrameDuplicates === true
                const newFrame = createDefaultFrame()
                const insertAt = anchorIdx + 1
                const afterFrames = [...beforeFrames]
                afterFrames.splice(insertAt, 0, newFrame)

                // Not in apply(): redo revives the parked session intact.
                if (!ensureFlipbookFrame(nodeId, newFrame.id)) return
                if (duplicate && srcFrameId) {
                    copyFlipbookFramePixels(nodeId, srcFrameId, newFrame.id)
                    // clonePixels may write in place.
                    invalidateOnionGhosts(nodeId, newFrame.id)
                }
                registerActiveFrame(nodeId, newFrame.id)
                bumpFlipbookRevision(nodeId)
                applySnapshotRef.current(nodeId, afterFrames, insertAt)

                const label = duplicate ? "Duplicate frame" : "Add blank frame"
                const revive = () => {
                    ensureFlipbookFrame(nodeId, newFrame.id)
                    // In case the parked session was LRU-evicted to bytes.
                    hydrateFramePixels(nodeId, newFrame.id)
                    registerActiveFrame(nodeId, newFrame.id)
                    bumpFlipbookRevision(nodeId)
                    applySnapshotRef.current(nodeId, afterFrames, insertAt)
                }
                const park = () => {
                    parkFlipbookFrame(nodeId, newFrame.id)
                    const backIdx = clampIndex(beforeActive, beforeFrames.length)
                    const backId = beforeFrames[backIdx]?.id
                    if (backId) registerActiveFrame(nodeId, backId)
                    bumpFlipbookRevision(nodeId)
                    applySnapshotRef.current(nodeId, beforeFrames, backIdx)
                }
                actionLog.append(makeFrameOpAction(nodeId, label, revive, park))
                return
            }

            case "deleteFrame": {
                if (beforeFrames.length <= 1) return
                const delIdx = beforeFrames.findIndex(f => f.id === action.frameId)
                if (delIdx < 0) return
                const afterFrames = beforeFrames.filter(f => f.id !== action.frameId)
                const activeId = beforeFrames[beforeActive]?.id
                // The active frame's successor slides in; any other delete
                // keeps the active one by id, not index.
                const afterActive = action.frameId === activeId
                    ? clampIndex(delIdx, afterFrames.length)
                    : Math.max(0, afterFrames.findIndex(f => f.id === activeId))
                const doDelete = () => {
                    parkFlipbookFrame(nodeId, action.frameId)
                    const nextId = afterFrames[afterActive]?.id
                    if (nextId) registerActiveFrame(nodeId, nextId)
                    bumpFlipbookRevision(nodeId)
                    applySnapshotRef.current(nodeId, afterFrames, afterActive)
                }
                const undoDelete = () => {
                    ensureFlipbookFrame(nodeId, action.frameId)
                    // In case the parked session was LRU-evicted to bytes.
                    hydrateFramePixels(nodeId, action.frameId)
                    const backId = beforeFrames[beforeActive]?.id
                    if (backId) registerActiveFrame(nodeId, backId)
                    bumpFlipbookRevision(nodeId)
                    applySnapshotRef.current(nodeId, beforeFrames, beforeActive)
                }
                doDelete()
                actionLog.append(makeFrameOpAction(nodeId, "Delete frame", doDelete, undoDelete))
                return
            }

            case "setHold": {
                // A pure frame-list snapshot, like reorder.
                const idx = beforeFrames.findIndex(f => f.id === action.frameId)
                if (idx < 0) return
                const hold = Math.max(1, Math.min(FLIPBOOK_MAX_HOLD, Math.round(action.hold)))
                if (beforeFrames[idx].hold === hold) return
                const afterFrames = beforeFrames.map((f, i) => (i === idx ? { ...f, hold } : f))
                const forward = () => {
                    bumpFlipbookRevision(nodeId)
                    applySnapshotRef.current(nodeId, afterFrames, beforeActive)
                }
                const backward = () => {
                    bumpFlipbookRevision(nodeId)
                    applySnapshotRef.current(nodeId, beforeFrames, beforeActive)
                }
                forward()
                actionLog.append(makeFrameOpAction(nodeId, `Hold x${hold}`, forward, backward))
                return
            }

            case "extractFrame": {
                const idx = beforeFrames.findIndex(f => f.id === action.frameId)
                if (idx < 0) return
                // Live session, else parked bytes (peek, not take).
                const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
                let png: ArrayBuffer | null = null
                const entry = getFlipbookFrame(nodeId, action.frameId)
                if (entry && gpu?.encodeTextureToPng) {
                    const tex = entry.session.layerTextureId(entry.layerId)
                    if (tex) {
                        const encoded = gpu.encodeTextureToPng(tex)
                        if (encoded) png = new Uint8Array(encoded).slice().buffer
                    }
                }
                if (!png) {
                    const pending = peekPendingFlipbookFrameBytes(nodeId, action.frameId)
                    if (pending) png = pending.slice(0)
                }
                if (!png) {
                    console.warn(`[Flipbook] extractFrame: no pixels for ${nodeId}/${action.frameId}`)
                    return
                }
                const assetRef = docContext?.embedBuffer(png, "png")
                if (!assetRef) {
                    console.warn("[Flipbook] extractFrame: no document handle to embed into")
                    return
                }

                const canvasW = params.width || 1024
                const canvasH = params.height || 1024
                const newNode = createGraphNode({ type: "image", x: 0, y: 0 })
                const fitted = computeFitRatioSize(newNode.width ?? 240, newNode.height ?? 240, canvasW, canvasH, "image")
                newNode.width = fitted.width
                newNode.height = fitted.height
                newNode.x = action.worldX - fitted.width / 2
                newNode.y = action.worldY - fitted.height / 2
                newNode.label = `Frame ${idx + 1}`
                newNode.params = { ...newNode.params, assetRef, canvasWidth: canvasW, canvasHeight: canvasH }

                const removing = !action.keepOriginal && beforeFrames.length > 1
                let afterFrames: FlipbookFrame[] | undefined
                let afterActive: number | undefined
                if (removing) {
                    afterFrames = beforeFrames.filter(f => f.id !== action.frameId)
                    const activeId = beforeFrames[beforeActive]?.id
                    afterActive = action.frameId === activeId
                        ? clampIndex(idx, afterFrames.length)
                        : Math.max(0, afterFrames.findIndex(f => f.id === activeId))
                }

                // ONE composite action: a single Cmd+Z reverts the node add and
                // the frame removal; the sync path revives the parked session.
                setNodes(prev => {
                    const next = prev.map(n =>
                        afterFrames && n.id === nodeId
                            ? { ...n, params: { ...n.params, frames: [...afterFrames], activeFrame: afterActive ?? 0 } }
                            : n,
                    )
                    next.push(newNode)
                    latestNodesRef.current = next
                    return next
                })
                emitActionRef.current({
                    type: "extractFlipbookFrame",
                    node: newNode,
                    flipbookNodeId: nodeId,
                    frames: afterFrames,
                    activeFrame: afterActive,
                })
                if (removing && afterFrames) {
                    parkFlipbookFrame(nodeId, action.frameId)
                    const nextId = afterFrames[afterActive ?? 0]?.id
                    if (nextId) registerActiveFrame(nodeId, nextId)
                    bumpFlipbookRevision(nodeId)
                }
                bumpNodeZOrder?.([newNode.id])
                selectNodes?.([newNode.id])
                return
            }

            case "insertImageFrame": {
                if (beforeFrames.length === 0) return
                const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
                if (!gpu || !magerie.canvas) return
                const store = getFlipbookSessions(nodeId)
                if (!store) return

                let srcTex = getNodeOutputTexture?.(action.sourceNodeId)
                let ownedSrc = false
                if (!srcTex || !gpu.hasTexture(srcTex)) {
                    srcTex = undefined
                    const srcNode = latestNodesRef.current.find(n => n.id === action.sourceNodeId)
                    const ref = (srcNode?.params as { assetRef?: string } | undefined)?.assetRef
                    if (ref && isEmbeddedAssetRef(ref)) {
                        const bytes = docContext?.readAsset(ref)
                        const decoded = bytes ? gpu.loadImageFromBytes(bytes) : null
                        if (decoded) { srcTex = decoded.textureId; ownedSrc = true }
                    }
                }
                if (!srcTex) {
                    console.warn(`[Flipbook] insertImageFrame: no pixels for source ${action.sourceNodeId}`)
                    return
                }
                const size = gpu.getTextureSize(srcTex)
                if (!size || size.width <= 0 || size.height <= 0) {
                    if (ownedSrc) gpu.releaseTexture(srcTex)
                    return
                }

                const newFrame = createDefaultFrame()
                const entry = ensureFlipbookFrame(nodeId, newFrame.id)
                if (!entry) {
                    if (ownedSrc) gpu.releaseTexture(srcTex)
                    return
                }
                // Through a temp canvas + clonePixels: a raw blit leaves the
                // COMPOSITE stale.
                const scale = Math.min(store.width / size.width, store.height / size.height)
                const fitW = Math.max(1, Math.round(size.width * scale))
                const fitH = Math.max(1, Math.round(size.height * scale))
                const dx = Math.floor((store.width - fitW) / 2)
                const dy = Math.floor((store.height - fitH) / 2)
                const resized = (fitW !== size.width || fitH !== size.height)
                    ? gpu.resizeTexture(srcTex, fitW, fitH)
                    : ""
                const blitSrc = resized || srcTex
                const temp = magerie.canvas.create(store.width, store.height)
                let written = false
                if (temp) {
                    const tempLayer = temp.addLayer()
                    if (tempLayer) {
                        gpu.blitTexture(temp.layerTextureId(tempLayer), blitSrc, dx, dy, 0, 0, fitW, fitH, 0, 1.0)
                        written = magerie.canvas.clonePixels(temp.id, tempLayer, entry.session.canvasId, entry.layerId, false) === true
                    }
                    temp.release()
                }
                if (resized) gpu.releaseTexture(resized)
                if (ownedSrc) gpu.releaseTexture(srcTex)
                if (!written) {
                    parkFlipbookFrame(nodeId, newFrame.id)
                    console.warn("[Flipbook] insertImageFrame: pixel write failed")
                    return
                }
                invalidateOnionGhosts(nodeId, newFrame.id)

                const insertAt = Math.max(0, Math.min(beforeFrames.length, action.index ?? beforeFrames.length))
                const afterFrames = [...beforeFrames]
                afterFrames.splice(insertAt, 0, newFrame)
                registerActiveFrame(nodeId, newFrame.id)
                bumpFlipbookRevision(nodeId)
                applySnapshotRef.current(nodeId, afterFrames, insertAt)

                // As addFrame: park on undo, revive on redo.
                const revive = () => {
                    ensureFlipbookFrame(nodeId, newFrame.id)
                    hydrateFramePixels(nodeId, newFrame.id)
                    registerActiveFrame(nodeId, newFrame.id)
                    bumpFlipbookRevision(nodeId)
                    applySnapshotRef.current(nodeId, afterFrames, insertAt)
                }
                const park = () => {
                    parkFlipbookFrame(nodeId, newFrame.id)
                    const backIdx = clampIndex(beforeActive, beforeFrames.length)
                    const backId = beforeFrames[backIdx]?.id
                    if (backId) registerActiveFrame(nodeId, backId)
                    bumpFlipbookRevision(nodeId)
                    applySnapshotRef.current(nodeId, beforeFrames, backIdx)
                }
                actionLog.append(makeFrameOpAction(nodeId, "Insert image frame", revive, park))
                return
            }

            case "reorderFrame": {
                const { from, to } = action
                if (from === to || from < 0 || from >= beforeFrames.length || to < 0 || to >= beforeFrames.length) return
                const afterFrames = [...beforeFrames]
                const [moved] = afterFrames.splice(from, 1)
                afterFrames.splice(to, 0, moved)
                const activeId = beforeFrames[beforeActive]?.id
                const afterActive = Math.max(0, afterFrames.findIndex(f => f.id === activeId))
                const forward = () => {
                    bumpFlipbookRevision(nodeId)
                    applySnapshotRef.current(nodeId, afterFrames, afterActive)
                }
                const backward = () => {
                    bumpFlipbookRevision(nodeId)
                    applySnapshotRef.current(nodeId, beforeFrames, beforeActive)
                }
                forward()
                actionLog.append(makeFrameOpAction(nodeId, "Reorder frames", forward, backward))
                return
            }
        }
    }, [latestNodesRef, actionLog, flipToFrame, registerActiveFrame, hydrateFramePixels, syncFlipbookNodes, isPixelFloatActiveRef, docContext, setNodes, bumpNodeZOrder, selectNodes, getNodeOutputTexture])

    return { handleFlipbookAction, syncFlipbookNodes }
}

function makeFrameOpAction(nodeId: string, label: string, forward: () => void, backward: () => void): Action {
    return {
        id: `flipbook-${Date.now()}-${nextFlipbookActionId++}`,
        scope: `node:${nodeId}`,
        kind: "flipbook-frame-op",
        label,
        timestamp: Date.now(),
        apply() { forward() },
        revert() { backward() },
    }
}
