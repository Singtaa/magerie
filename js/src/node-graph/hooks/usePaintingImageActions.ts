// Image-node control-bar actions (flip, rotate90, fill, resize, crop, lock)
// on the node's native layers, each a paint-history undo entry.

import { useCallback } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import { nextPaintVersion } from "../../determinism"
import type { ActionLog, Action, ActionKind } from "../../actions"
import type { GraphNode, ImageAction } from "../types"
import { buildBrushClipMask, type Selection } from "../../lasso"
import { runBundledInpaint } from "../../nodes"
import { beginInpaint, endInpaint, isInpaintInFlight } from "../inpaintStatus"
import { engineKey } from "./paintCompositing"
import { imageCommand, noteBoardCommand } from "../boardCommands"
import { getActiveLayer } from "./usePainting"
import type { NativeSessionEntry } from "./usePainting"
import type { PaintingBoard } from "./usePaintingLayerOps"
import type { ActiveStrokes } from "./activeStrokes"
import type { ChangePhase } from "../../utils"
import type { UsePaintingImageActionsOptions, UsePaintingImageActionsResult, UsePaintingOptions } from "./types"

function getImageActionLabel(action: ImageAction): string {
    switch (action.type) {
        case "flipH": return "Flip horizontal"
        case "flipV": return "Flip vertical"
        case "rotate90": return "Rotate 90°"
        case "fill": return "Fill"
        case "contentAwareFill": return "Content-Aware Fill"
        case "resize": return "Resize canvas"
        case "crop": return "Crop"
        case "toggleLock":
        case "toggleLayers":
        case "openCrop":
            return action.type
    }
}

export function usePaintingImageActions(options: UsePaintingImageActionsOptions): UsePaintingImageActionsResult {
    const {
        board,
        latestNodesRef,
        activeStrokes,
        nativeSessionsRef,
        ensureNativeSessionRef,
        onRegisterPaintCanvasRef,
        onPaintStrokeRef,
        handleParamChange,
        getPipelineRegistrationTextureId,
        updateLayerThumbnail,
        buildPaintAction,
        actionLog,
        setPaintOverlayVersion,
        lassoSelectionRef,
    } = options

    // Inpaints the selection with the bundled on-device model as one undoable
    // step. Async, so session and layer are re-acquired after the await; the
    // inpaintStatus registry swallows repeats and drives the busy pill.
    const runContentAwareFill = useCallback(async (nodeId: string): Promise<void> => {
        const gpu = magerie.gpu
        if (!gpu) return
        if (isInpaintInFlight(nodeId)) return

        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node || node.type !== "image") return
        const params = node.params as Record<string, unknown>
        const canvasW = (params.canvasWidth as number) ?? 1024
        const canvasH = (params.canvasHeight as number) ?? 1024
        const sessionEntry = ensureNativeSessionRef.current(nodeId, canvasW, canvasH, "")
        if (!sessionEntry) return

        // Live dims: params can lag earlier resizes.
        const live = magerie.canvas?.get(sessionEntry.session.canvasId)
        const w = live?.width ?? canvasW
        const h = live?.height ?? canvasH

        // 255 = fill; null when the selection misses this node.
        const fillMask = buildBrushClipMask(lassoSelectionRef?.current ?? null, node, { w, h })
        if (!fillMask) return

        const layerInfo = getActiveLayer(node)
        const layerId = layerInfo?.layerId ?? ""
        const nativeLayerId = sessionEntry.layerMap.get(layerId) ?? sessionEntry.layerMap.get("")
        if (!nativeLayerId) return
        const layerTex = sessionEntry.session.layerTextureId(nativeLayerId)
        if (!layerTex) return
        const rb = gpu.readbackTexture(layerTex)
        if (!rb || rb.width !== w || rb.height !== h) return

        beginInpaint(nodeId)
        try {
            const result = await runBundledInpaint({ data: rb.data, width: w, height: h }, fillMask)

            // Bail if the canvas changed size mid-run.
            const entry = nativeSessionsRef.current.get(nodeId)
            if (!entry) return
            const live2 = magerie.canvas?.get(entry.session.canvasId)
            if ((live2?.width ?? w) !== w || (live2?.height ?? h) !== h) return
            const nlid = entry.layerMap.get(layerId) ?? entry.layerMap.get("")
            if (!nlid) return

            // clonePixels records the entry buildPaintAction's undo walks.
            const resultTex = gpu.createTextureFromRGBA(result.data, w, h)
            const temp = magerie.canvas?.create(w, h)
            if (temp) {
                const tempLayer = temp.addLayer()
                const tempTex = temp.layerTextureId(tempLayer)
                gpu.blitTexture(tempTex, resultTex, 0, 0, 0, 0, w, h, 0, 1.0)
                magerie.canvas?.clonePixels(temp.id, tempLayer, entry.session.canvasId, nlid)
                temp.release()
            }
            gpu.releaseTexture(resultTex)

            const registerTex = getPipelineRegistrationTextureId(nodeId, layerId)
            if (registerTex) {
                onRegisterPaintCanvasRef.current?.(nodeId, registerTex, `paintCanvasTextureId:${layerId}`)
            }
            updateLayerThumbnail(nodeId, layerId)
            const version = nextPaintVersion(nodeId)
            onPaintStrokeRef.current?.(nodeId, version)
            actionLog.append(buildPaintAction(nodeId, [engineKey(nodeId, layerId)], "Content-Aware Fill", "image-contentAwareFill"))
            setPaintOverlayVersion(v => v + 1)
        } catch (e) {
            console.log("[content-aware-fill]", (e as Error).message)
        } finally {
            endInpaint(nodeId)
        }
    }, [latestNodesRef, ensureNativeSessionRef, nativeSessionsRef, lassoSelectionRef,
        getPipelineRegistrationTextureId, onRegisterPaintCanvasRef, updateLayerThumbnail,
        onPaintStrokeRef, buildPaintAction, actionLog, setPaintOverlayVersion])

    const runImageAction = useCallback((nodeId: string, action: ImageAction) => {
        const gpu = magerie.gpu
        if (!gpu) return

        if (action.type === "contentAwareFill") {
            void runContentAwareFill(nodeId)
            return
        }

        if (action.type === "toggleLock") {
            const node = latestNodesRef.current.find(n => n.id === nodeId)
            const currentLocked = (node?.params as Record<string, unknown>)?.locked ?? false
            handleParamChange(nodeId, "locked", !currentLocked)
            return
        }

        if (activeStrokes.hasNode(nodeId)) return

        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node) return
        const layerInfo = getActiveLayer(node)

        const params = node.params as Record<string, unknown>
        const canvasW = (params.canvasWidth as number) ?? 1024
        const canvasH = (params.canvasHeight as number) ?? 1024
        const sessionEntry = ensureNativeSessionRef.current(nodeId, canvasW, canvasH, "")
        if (!sessionEntry) return

        // These reallocate EVERY layer, which same-size clonePixels rejects:
        // one new texture per layer, installed as one native canvas resize.
        // The native canvas drives both display size and pipeline output.
        if (action.type === "resize" || action.type === "crop" || action.type === "rotate90") {
            const liveHandle = magerie.canvas?.get(sessionEntry.session.canvasId)
            const oldW = liveHandle?.width ?? canvasW
            const oldH = liveHandle?.height ?? canvasH

            const layers = layerInfo ? layerInfo.layers : [{ id: "" }]
            const pairs: string[] = []        // [nativeLayerId, texId, ...]
            const tempTextures: string[] = [] // released after install
            let newW = oldW
            let newH = oldH

            for (const layer of layers) {
                const nativeLayerId = sessionEntry.layerMap.get(layer.id)
                    ?? sessionEntry.layerMap.get("")
                if (!nativeLayerId) continue
                const layerTex = sessionEntry.session.layerTextureId(nativeLayerId)
                if (!layerTex) continue

                let resultTex: string | undefined
                if (action.type === "resize") {
                    resultTex = gpu.resizeTexture(layerTex, action.width, action.height)
                    newW = action.width
                    newH = action.height
                } else if (action.type === "rotate90") {
                    resultTex = gpu.rotateTexture90(layerTex, 1)
                    newW = oldH
                    newH = oldW
                } else {
                    const a = action as { width: number; height: number; anchorX: -1 | 0 | 1; anchorY: -1 | 0 | 1 }
                    const dw = a.width - oldW
                    const dh = a.height - oldH
                    const offsetX = a.anchorX === -1 ? 0 : a.anchorX === 0 ? Math.round(dw / 2) : dw
                    const offsetY = a.anchorY === -1 ? 0 : a.anchorY === 0 ? Math.round(dh / 2) : dh
                    const r = gpu.cropExtendTexture(layerTex, a.width, a.height, offsetX, offsetY)
                    if (r) {
                        resultTex = r.textureId
                        newW = r.width
                        newH = r.height
                    }
                }
                if (!resultTex) continue
                pairs.push(nativeLayerId, resultTex)
                tempTextures.push(resultTex)
            }

            if (pairs.length === 0) return
            const ok = sessionEntry.session.resizeCanvas(newW, newH, pairs)
            for (const t of tempTextures) gpu.releaseTexture(t)
            if (!ok) return

            // Params sync TRANSIENTLY: the resize action is the one undo record,
            // and the native dims drive the displayed size.
            const layerIds = layers.map(l => l.id)
            // Now and on each walk, on the board mounted then.
            const refreshAll = () => {
                const b = board()
                const entry = b.resolveSession(nodeId)
                if (!entry) return
                const handle = magerie.canvas?.get(entry.session.canvasId)
                if (handle) {
                    b.handleParamChange(nodeId, "canvasWidth", handle.width, "commit", true)
                    b.handleParamChange(nodeId, "canvasHeight", handle.height, "commit", true)
                }
                for (const layerId of layerIds) {
                    const registerTex = b.getPipelineRegistrationTextureId(nodeId, layerId || null)
                    if (registerTex) {
                        b.onRegisterPaintCanvasRef.current?.(
                            nodeId, registerTex,
                            layerId ? `paintCanvasTextureId:${layerId}` : undefined,
                        )
                    }
                    if (layerId) b.updateLayerThumbnail(nodeId, layerId)
                }
                const version = nextPaintVersion(nodeId)
                b.onPaintStrokeRef.current?.(nodeId, version)
                b.setPaintOverlayVersion(v => v + 1)
            }

            refreshAll()

            const base = buildPaintAction(
                nodeId, [engineKey(nodeId, layerIds[0] ?? "")],
                getImageActionLabel(action), `image-${action.type}`,
            )
            const swap = (dir: "undo" | "redo") => {
                const entry = board().resolveSession(nodeId)
                if (!entry) return
                const walked = dir === "undo" ? entry.session.undo() : entry.session.redo()
                if (!walked) return
                refreshAll()
            }
            actionLog.append({ ...base, apply: () => swap("redo"), revert: () => swap("undo") })
            return
        }

        const targetLayers = layerInfo
            ? (action.type === "fill" && (action as { layerId?: string }).layerId
                ? layerInfo.layers.filter(l => l.id === (action as { layerId?: string }).layerId)
                : layerInfo.layers)
            : []
        const undoKeys: string[] = []
        // One native entry per layer cloned; the undo walks them all.
        let nativeSteps = 0

        const applyToLayer = (layerId: string) => {
            const nativeLayerId = sessionEntry.layerMap.get(layerId)
                ?? sessionEntry.layerMap.get("")
            if (!nativeLayerId) return
            const layerTex = sessionEntry.session.layerTextureId(nativeLayerId)
            if (!layerTex) return
            const w = sessionEntry.session.canvasId
                ? magerie.canvas?.get(sessionEntry.session.canvasId)?.width ?? canvasW
                : canvasW
            const h = sessionEntry.session.canvasId
                ? magerie.canvas?.get(sessionEntry.session.canvasId)?.height ?? canvasH
                : canvasH

            // Flip and fill only.
            let resultTex: string | undefined
            switch (action.type) {
                case "flipH": {
                    resultTex = gpu.applyTransform(layerTex, 0, 0, 1, 0, 1, 0)
                    break
                }
                case "flipV": {
                    resultTex = gpu.applyTransform(layerTex, 0, 0, 1, 0, 0, 1)
                    break
                }
                case "fill": {
                    const { r, g, b } = (action as { color: { r: number; g: number; b: number } }).color
                    resultTex = gpu.createBlankTexture(w, h, r / 255, g / 255, b / 255, 1)
                    break
                }
            }
            if (!resultTex) return
            const temp = magerie.canvas?.create(w, h)
            let cloned = false
            if (temp) {
                const tempLayer = temp.addLayer()
                const tempTex = temp.layerTextureId(tempLayer)
                gpu.blitTexture(tempTex, resultTex, 0, 0, 0, 0, w, h, 0, 1.0)
                cloned = magerie.canvas?.clonePixels(temp.id, tempLayer, sessionEntry.session.canvasId, nativeLayerId) ?? false
                temp.release()
            }
            gpu.releaseTexture(resultTex)
            if (!cloned) return
            nativeSteps++

            const stateKey = `paintCanvasTextureId:${layerId}`
            const registerTex = getPipelineRegistrationTextureId(nodeId, layerId)
            if (registerTex) {
                onRegisterPaintCanvasRef.current?.(nodeId, registerTex, stateKey)
            }
            undoKeys.push(engineKey(nodeId, layerId))
            updateLayerThumbnail(nodeId, layerId)
        }

        if (layerInfo) {
            for (const layer of targetLayers) applyToLayer(layer.id)
        } else {
            // Old unlayered docs.
            applyToLayer("")
        }

        const version = nextPaintVersion(nodeId)
        onPaintStrokeRef.current?.(nodeId, version)

        if (undoKeys.length > 0 && (action.type === "flipH" || action.type === "flipV" || action.type === "fill")) {
            const paintAction = buildPaintAction(nodeId, undoKeys, getImageActionLabel(action), `image-${action.type}`, nativeSteps)
            actionLog.append(paintAction)
        }

        setPaintOverlayVersion(v => v + 1)
    }, [handleParamChange, latestNodesRef, getPipelineRegistrationTextureId, updateLayerThumbnail,
        buildPaintAction, actionLog, activeStrokes, ensureNativeSessionRef,
        onRegisterPaintCanvasRef, onPaintStrokeRef, setPaintOverlayVersion, runContentAwareFill, board])

    // Every entry (the node menu, a dialog, the fill picker, a replay) comes
    // here: each op that takes its parameters is an Action Bar command.
    const handleImageAction = useCallback((nodeId: string, action: ImageAction) => {
        noteBoardCommand(actionLog, imageCommand(action), () => runImageAction(nodeId, action))
    }, [runImageAction, actionLog])

    return { handleImageAction }
}
