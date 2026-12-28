// NodeGraph owns the dialogs' state; this renders them and wires confirm /
// cancel. TestIDs are what crop-dialog, resize-dialog, fill-color-picker and
// the ConfirmDialog tests find. The scrub confirm appears when a stroke from a
// scrubbed-back cursor would truncate >= `scrubConfirmThreshold` redo entries.

import React from "react"
import { ConfirmDialog } from "../components"
import { CropDialog } from "./ResizeCropDialog"
import type { CropResult } from "./ResizeCropDialog"
import { ResizeDialog } from "./ResizeDialog"
import { SplitSheetDialog } from "./flipbook"
import { FillColorPicker } from "./FillColorPicker"
import type { ImageAction } from "./types"
import type { BoardConfirmRequest } from "./graphNodeSlotCtx"

export interface NodeGraphDialogsProps {
    /** Null when closed. */
    cropDialog: { nodeId: string; width: number; height: number } | null
    onCloseCropDialog: () => void

    /** Null when closed. */
    resizeDialog: { nodeId: string; width: number; height: number } | null
    onCloseResizeDialog: () => void

    /** Null when closed. */
    splitSheetDialog: { nodeId: string } | null
    onCloseSplitSheetDialog: () => void
    /** NodeGraph resolves pixels and commits the node. */
    onSplitSheet: (nodeId: string, cols: number, rows: number) => void

    /** Null when closed. */
    fillPicker: { nodeId: string; layerId: string } | null
    /** The picker's initial swatch. */
    lastFillColorHex: string
    onFillConfirm: (hex: string) => void
    onFillCancel: () => void

    /** Null when closed. */
    deleteConfirmDialog: {
        sourceIds: string[]
        survivingInstanceIds: string[]
        otherIds: string[]
    } | null
    onReleaseInstances: () => void
    onDeleteAllInstances: () => void
    onCancelDeleteConfirm: () => void

    /** Null when closed. `commit` / `cancel` resolve usePainting's held
     *  stroke. */
    scrubConfirmDialog: {
        discardCount: number
        commit: () => void
        cancel: () => void
    } | null
    onScrubConfirmKeep: () => void
    onScrubConfirmUndo: () => void

    /** A node body's question (ctx.confirm); null when none is up. */
    boardConfirm: BoardConfirmRequest | null
    onBoardConfirm: () => void
    onBoardConfirmCancel: () => void

    /** Routed to `stableHandleImageAction` so the paint pipeline and
     *  ActionLog see crop/resize. */
    onImageAction: (nodeId: string, action: ImageAction) => void
}

export function NodeGraphDialogs(props: NodeGraphDialogsProps): React.ReactElement {
    const {
        cropDialog, onCloseCropDialog,
        resizeDialog, onCloseResizeDialog,
        splitSheetDialog, onCloseSplitSheetDialog, onSplitSheet,
        fillPicker, lastFillColorHex, onFillConfirm, onFillCancel,
        deleteConfirmDialog, onReleaseInstances, onDeleteAllInstances, onCancelDeleteConfirm,
        scrubConfirmDialog, onScrubConfirmKeep, onScrubConfirmUndo,
        boardConfirm, onBoardConfirm, onBoardConfirmCancel,
        onImageAction,
    } = props

    return (
        <>
            {/* Crop dialog */}
            {cropDialog && (
                <CropDialog
                    currentWidth={cropDialog.width}
                    currentHeight={cropDialog.height}
                    onConfirm={(result: CropResult) => {
                        const { nodeId } = cropDialog
                        onCloseCropDialog()
                        onImageAction(nodeId, {
                            type: "crop",
                            width: result.width,
                            height: result.height,
                            anchorX: result.anchor.x,
                            anchorY: result.anchor.y,
                        })
                    }}
                    onCancel={onCloseCropDialog}
                />
            )}

            {/* Resize dialog */}
            {resizeDialog && (
                <ResizeDialog
                    currentWidth={resizeDialog.width}
                    currentHeight={resizeDialog.height}
                    onConfirm={(result) => {
                        const { nodeId } = resizeDialog
                        onCloseResizeDialog()
                        onImageAction(nodeId, {
                            type: "resize",
                            width: result.width,
                            height: result.height,
                        })
                    }}
                    onCancel={onCloseResizeDialog}
                />
            )}

            {/* Split-into-Flipbook dialog */}
            {splitSheetDialog && (
                <SplitSheetDialog
                    onConfirm={(result) => {
                        const { nodeId } = splitSheetDialog
                        onCloseSplitSheetDialog()
                        onSplitSheet(nodeId, result.cols, result.rows)
                    }}
                    onCancel={onCloseSplitSheetDialog}
                />
            )}

            {/* Fill color picker */}
            {fillPicker && (
                <FillColorPicker
                    initialColor={lastFillColorHex}
                    onConfirm={onFillConfirm}
                    onCancel={onFillCancel}
                />
            )}

            {/* Delete source-with-instances confirmation dialog */}
            {deleteConfirmDialog && (() => {
                const srcCount = deleteConfirmDialog.sourceIds.length
                const instCount = deleteConfirmDialog.survivingInstanceIds.length
                const srcWord = srcCount === 1 ? "this node" : `these ${srcCount} nodes`
                const instWord = instCount === 1 ? "1 linked instance" : `${instCount} linked instances`
                return (
                    <ConfirmDialog
                        title={srcCount === 1 ? "Delete linked node?" : "Delete linked nodes?"}
                        message={`You're deleting ${srcWord}, which has ${instWord}. Release converts instances into independent copies. Delete all removes everything.`}
                        cancelLabel="Cancel"
                        secondaryConfirmLabel="Release instances"
                        onSecondaryConfirm={onReleaseInstances}
                        confirmLabel="Delete all"
                        destructive={true}
                        onConfirm={onDeleteAllInstances}
                        onCancel={onCancelDeleteConfirm}
                    />
                )
            })()}

            {/* A node body's question (ctx.confirm) */}
            {boardConfirm && (
                <ConfirmDialog
                    title={boardConfirm.title}
                    message={boardConfirm.message}
                    confirmLabel={boardConfirm.confirmLabel}
                    destructive={boardConfirm.destructive === true}
                    enterConfirms={boardConfirm.enterConfirms !== false}
                    onConfirm={onBoardConfirm}
                    onCancel={onBoardConfirmCancel}
                />
            )}

            {/* Scrub-discard confirmation dialog */}
            {scrubConfirmDialog && (() => {
                const n = scrubConfirmDialog.discardCount
                const stepWord = n === 1 ? "1 redo step" : `${n} redo steps`
                return (
                    <ConfirmDialog
                        title="Discard redo history?"
                        message={`Keeping this stroke discards ${stepWord} above the current cursor.`}
                        confirmLabel="Keep stroke"
                        cancelLabel="Undo stroke"
                        buttonsOnly
                        onConfirm={onScrubConfirmKeep}
                        onCancel={onScrubConfirmUndo}
                    />
                )
            })()}
        </>
    )
}
