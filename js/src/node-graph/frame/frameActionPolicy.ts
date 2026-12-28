// The Frame's share of the action policy (#926 A10 step 7-1,
// docs/frame-domain-seams-design.md): whether a Frame action is an undo step,
// and its History label. actionPolicy asks it first, as applyGraphAction hands
// applyFrameAction every action it does not reduce, so core keeps no Frame
// case. The owned types are the 38 applyFrameAction reduces.

import type { NodeGraphAction } from "../types"
import type { FrameActionPolicy } from "./types"

/** The action types the Frame domain owns. A key not in NodeGraphAction fails
 *  to compile; a Frame type left out fails both switches below, and core's
 *  switches in actionPolicy fail for a type in neither. */
const FRAME_ACTION_TYPES = {
    duplicateFrameMembers: true,
    addVectorPath: true, updateVectorPath: true, removeVectorPath: true, removeVectorPaths: true,
    addFrameImage: true, updateFrameImage: true, removeFrameImage: true,
    setVectorPathStyle: true, setVectorPathStyles: true, setVectorPathFrame: true,
    setVectorFrameSize: true, scaleVectorFrame: true, setVectorFrameOutputSize: true,
    reparentVectorItem: true, moveVectorItemsToFrames: true,
    createVectorGroup: true, ungroupVectorGroup: true, removeVectorGroup: true, setVectorGroupProps: true,
    removeFrameMembers: true, pasteFrameMembers: true,
    addTextObject: true, updateTextObject: true, setTextObjectStyle: true, removeTextObject: true, removeTextObjects: true,
    setVectorPathArc: true, setVectorMemberSizes: true, setVectorMemberOpacity: true, setVectorMasks: true, transformFrameMembers: true,
    setVectorMemberBlend: true, reorderVectorItems: true, hideLockVectorItems: true, setVectorMemberName: true,
    convertPathToMask: true, releaseMaskToPath: true,
} as const satisfies Partial<Record<NodeGraphAction["type"], true>>

export type FrameAction = Extract<NodeGraphAction, { type: keyof typeof FRAME_ACTION_TYPES }>

function isUndoable(action: FrameAction): boolean {
    switch (action.type) {
        case "duplicateFrameMembers":
            return !action.interim

        case "addVectorPath":
        case "updateVectorPath":
        case "removeVectorPath":
        case "removeVectorPaths":
        case "addFrameImage":
        case "updateFrameImage":
        case "removeFrameImage":
        case "setVectorPathStyle":
        case "setVectorPathStyles":
        case "setVectorPathFrame":
        case "setVectorFrameSize":
        case "scaleVectorFrame":
        case "setVectorFrameOutputSize":
        case "reparentVectorItem":
        case "moveVectorItemsToFrames":
        case "createVectorGroup":
        case "ungroupVectorGroup":
        case "removeFrameMembers":
        case "pasteFrameMembers":
        case "removeVectorGroup":
        case "addTextObject":
        case "updateTextObject":
        case "setTextObjectStyle":
        case "removeTextObject":
        case "removeTextObjects":
            return true

        // Except transient collapse toggles and a field's live moves.
        case "setVectorGroupProps":
            return !action.transient && !action.live

        // A drag's live moves (a handle's, a field's) are the board's alone.
        case "setVectorPathArc":
        case "setVectorMemberSizes":
        case "setVectorMemberOpacity":
        case "setVectorMasks":
        case "transformFrameMembers":
            return !action.live

        case "setVectorMemberBlend":
        case "reorderVectorItems":
        case "hideLockVectorItems":
        case "setVectorMemberName":
        case "convertPathToMask":
        case "releaseMaskToPath": return true
    }
}

function label(action: FrameAction): string {
    switch (action.type) {
        case "addVectorPath":
            return "Draw path"
        case "updateVectorPath":
            return action.setFrameId !== undefined
                ? (action.setFrameId ? "Add to frame" : "Remove from frame")
                : "Edit path"
        case "removeVectorPath":
            return "Delete path"
        case "removeVectorPaths":
            return action.pathIds.length === 1 ? "Delete path" : `Delete ${action.pathIds.length} paths`
        case "addFrameImage":
            return "Place image"
        case "updateFrameImage":
            return "Move image"
        case "removeFrameImage":
            return "Delete image"
        case "setVectorPathStyle":
            return "Style path"
        case "setVectorPathStyles":
            return action.pathIds.length === 1 ? "Style path" : `Style ${action.pathIds.length} paths`
        case "setVectorPathFrame":
            return action.frameId ? "Add to frame" : "Remove from frame"
        case "setVectorFrameSize":
            return "Resize frame"
        case "scaleVectorFrame":
            return "Scale frame"
        case "setVectorFrameOutputSize":
            return "Frame output size"
        case "reparentVectorItem":
            return "Move item"
        case "moveVectorItemsToFrames":
            return action.items.length === 1 ? "Move to frame" : `Move ${action.items.length} items to frames`
        case "createVectorGroup":
            return "Group"
        case "ungroupVectorGroup":
            return "Ungroup"
        case "removeVectorGroup":
            return (action.groupIds?.length ?? 1) > 1 ? "Delete groups" : "Delete group"
        case "removeFrameMembers":
            return "Cut"
        case "pasteFrameMembers":
            return "Paste"
        case "duplicateFrameMembers":
            return "Duplicate"
        case "setVectorGroupProps":
            return action.name !== undefined ? "Rename" : "Edit group"
        case "setVectorMemberBlend": return "Blend mode"
        case "reorderVectorItems": return "Reorder"
        case "hideLockVectorItems": return action.locked !== undefined ? (action.locked ? "Lock" : "Unlock") : action.visible === false ? "Hide" : "Show"
        case "setVectorMemberSizes": return "Resize"
        case "setVectorMemberOpacity": return "Opacity"
        case "setVectorMemberName": return "Rename"
        case "transformFrameMembers": return "Transform"
        case "setVectorPathArc": return "Arc"
        case "setVectorMasks": return "Edit mask"
        case "convertPathToMask": return "Use as mask"
        case "releaseMaskToPath": return "Release mask"
        case "addTextObject":
            return "Add text"
        case "updateTextObject":
            if (action.maxWidth !== undefined || action.boxHeight !== undefined) return "Resize text"
            return action.text !== undefined && action.x === undefined && action.y === undefined
                ? "Edit text"
                : "Move text"
        case "setTextObjectStyle":
            return "Style text"
        case "removeTextObject":
            return "Delete text"
        case "removeTextObjects":
            return action.textIds.length === 1 ? "Delete text" : `Delete ${action.textIds.length} texts`
    }
}

export const frameActionPolicy: FrameActionPolicy = {
    owns: (action): action is FrameAction => Object.prototype.hasOwnProperty.call(FRAME_ACTION_TYPES, action.type),
    isUndoable,
    label,
}
