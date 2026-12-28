// Node and connection context-menu handlers. Every dependency is an option.
// Menu ITEMS for image and flipbook nodes, and Render on any node that makes
// video, are built in ../nodeContextMenuExtras; this only wires the handlers
// they call.

import { useCallback, useRef } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, Connection as ConnectionData, ImageAction, NodeGraphAction, ContextMenuItem } from "../types"
import { NODE_WIDTH } from "../types"
import type { PlaybackStore } from "../../pipeline"
import type { NodeInteractionStore } from "../interactionStore"
import type { useDocumentOptional } from "../../context"
import { bumpFlipbookRevision } from "../../canvas"
import { createFlipbookFromSheetTexture } from "../flipbook"
import { regroupImageNodeMenu, imageNodeMenuItems, flipbookMenuItems, renderMenuItems } from "../nodeContextMenuExtras"
import type { useNodeSelection } from "./useNodeSelection"
import type { useGraphFraming } from "./useGraphFraming"
import type { ChangePhase } from "../../utils"
import type { UseLassoSelectionOpsResult, UseNodeMenuHandlersOptions, UseNodeGraphContextMenuResult } from "./types"

export function useNodeMenuHandlers(options: UseNodeMenuHandlersOptions) {
    const {
        playbackStore,
        setNodes,
        latestNodesRef,
        latestConnectionsRef,
        emitAction,
        interactionStore,
        selectedNodeIdsRef,
        selectNodes,
        setResizeDialog,
        setSplitSheetDialog,
        setFillPicker,
        fillPickerRef,
        handleParamChange,
        docContextRef,
        stableHandleImageAction,
        onOpenContextMenuRef,
        getSelectionMenuItems,
        getImageNodeDisplaySize,
        contextMenu,
        slotFactsRef,
    } = options

    const lastFillColorRef = useRef("#ffffff")

    // Pixels from the live pipeline output, else a decode of the assetRef (a
    // fresh or pipeline-less node).
    const handleSplitSheet = useCallback((nodeId: string, cols: number, rows: number) => {
        const src = latestNodesRef.current.find(n => n.id === nodeId)
        const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
        if (!src || !gpu) return
        let tex = playbackStore?.getSnapshot().nodeOutputTextures.get(nodeId)
        let owned = false
        if (!tex || !gpu.hasTexture(tex)) {
            const ref = (src.params as Record<string, unknown> | undefined)?.assetRef as string | undefined
            const bytes = ref ? docContextRef.current?.readAsset?.(ref) : undefined
            const decoded = bytes ? gpu.loadImageFromBytes(bytes) : undefined
            if (decoded) { tex = decoded.textureId; owned = true }
        }
        if (!tex) { console.warn(`[SplitSheet] no pixels for ${nodeId}`); return }
        const fb = createFlipbookFromSheetTexture(tex, cols, rows, src.x + (src.width ?? NODE_WIDTH) + 60, src.y)
        if (owned) gpu.releaseTexture(tex)
        if (!fb) { console.warn(`[SplitSheet] could not slice ${cols}x${rows} from ${nodeId}`); return }
        setNodes(prev => {
            const next = [...prev, fb]
            latestNodesRef.current = next
            return next
        })
        interactionStore.bumpZ([fb.id])
        emitAction({ type: "addNode", node: fb })
    }, [playbackStore, interactionStore, emitAction, setNodes, latestNodesRef])

    const handleFillConfirm = useCallback((hex: string) => {
        const fp = fillPickerRef.current
        if (!fp) return
        lastFillColorRef.current = hex
        if (fp.target === "flipbookBackground") {
            // Paper colour: an undoable param. It's baked into the video, so
            // the revision moves too (stale dot).
            handleParamChange(fp.nodeId, "backgroundColor", hex)
            bumpFlipbookRevision(fp.nodeId)
            setFillPicker(null)
            return
        }
        const r = parseInt(hex.slice(1, 3), 16)
        const g = parseInt(hex.slice(3, 5), 16)
        const b = parseInt(hex.slice(5, 7), 16)
        stableHandleImageAction(fp.nodeId, { type: "fill", color: { r, g, b }, layerId: fp.layerId })
        setFillPicker(null)
    }, [stableHandleImageAction, handleParamChange])

    const handleFillCancel = useCallback(() => {
        setFillPicker(null)
    }, [])

    const handleNodeContextMenu = useCallback((nodeId: string, position: { x: number; y: number }) => {
        // Inside the ants, the selection menu wins even over a node. Checked
        // before selecting the node so the node selection doesn't change.
        const selectionItems = getSelectionMenuItems(position)
        if (selectionItems) {
            onOpenContextMenuRef.current?.(selectionItems, position)
            return
        }
        // Keep a multi-selection the node is part of.
        if (!selectedNodeIdsRef.current.has(nodeId)) {
            selectNodes([nodeId])
            selectedNodeIdsRef.current = new Set([nodeId])
        }
        let items = contextMenu.getNodeMenuItems(nodeId)

        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (node?.type === "image") {
            items = regroupImageNodeMenu([...items, ...imageNodeMenuItems(node, {
                connections: latestConnectionsRef.current,
                handleImageAction: stableHandleImageAction,
                getDisplaySize: getImageNodeDisplaySize,
                openResizeDialog: (id, width, height) => setResizeDialog({ nodeId: id, width, height }),
                openSplitSheetDialog: (id) => setSplitSheetDialog({ nodeId: id }),
                openFillPicker: (id, layerId) => setFillPicker({ nodeId: id, layerId }),
            })])
        }
        if (node?.type === "flipbook") {
            items = [...items, ...flipbookMenuItems(node, {
                openBackgroundColorPicker: (id, currentHex) => {
                    lastFillColorRef.current = currentHex
                    setFillPicker({ nodeId: id, layerId: "", target: "flipbookBackground" })
                },
            })]
        }
        if (node) {
            items = [...items, ...renderMenuItems(node, slotFactsRef.current.get(nodeId), {
                pressButton: (id, nodeType, buttonKey) => emitAction({ type: "nodeButtonPress", nodeId: id, nodeType, buttonKey }),
            })]
        }

        onOpenContextMenuRef.current?.(items, position)
    }, [contextMenu, getSelectionMenuItems, emitAction])

    const handleConnectionContextMenu = useCallback((connectionId: string, position: { x: number; y: number }) => {
        const items = contextMenu.getConnectionMenuItems(connectionId)
        onOpenContextMenuRef.current?.(items, position)
    }, [contextMenu])

    return {
        lastFillColorRef,
        handleSplitSheet,
        handleFillConfirm,
        handleFillCancel,
        handleNodeContextMenu,
        handleConnectionContextMenu,
    }
}
