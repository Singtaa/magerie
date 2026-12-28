// Logic over the NodeGraphAction union, kept out of the types.ts shape file.
// The Frame actions are the frame domain's (frameActionPolicy, #926 A10 step
// 7-1): each function asks it first, so its switch covers only the rest of the
// union, and an action type the switch and the domain both miss fails tsc.

import type { NodeGraphAction } from "./types"
import { frameActionPolicy } from "./frame"

/** The items a moveSelection moves: every id list but `groupIds` (mask
 *  geometry riding a Frame move, never selected on its own). */
export function moveSelectionItemCount(a: Extract<NodeGraphAction, { type: "moveSelection" }>): number {
    return a.nodeIds.length + a.strokeIds.length + (a.pathIds?.length ?? 0) + (a.textIds?.length ?? 0) + (a.imageIds?.length ?? 0)
}

export function isUndoableAction(action: NodeGraphAction): boolean {
    if (frameActionPolicy.owns(action)) return frameActionPolicy.isUndoable(action)
    switch (action.type) {
        case "moveNodes":
        case "moveStrokes":
        case "moveSelection":
        case "resizeNode":
        case "rotateNode":
        case "paramChange":
            return !action.interim

        // buildLayerOpAction is the undo record, in the node's scope; no
        // duplicate graph snapshot.
        case "layerOp":
            return false

        // useFlipbookFrames' per-node entry is the undo record.
        case "flipbookOp":
            return false

        case "selectNodes":
        case "selectConnections":
        case "clearSelection":
            return false

        // Paint undo is its own ActionLog action (buildPaintAction).
        case "paintStroke":
        // Side effects of copy and paste.
        case "clonePaintedTextures":
        case "clipboardCopy":
            return false

        case "nodeButtonPress":
            return false

        // Derived updates (Text directive sync, Renderer2D probe-compile)
        // opt out: they re-fire when the user's action is restored.
        case "setGraph":
            return !action.nonUndoable

        case "addNode":
        case "addNodes":
        case "extractFlipbookFrame":
        case "importFlipbookFrames":
        case "removeNodes":
        case "addConnection":
        case "removeConnections":
        case "replaceConnection":
        case "addNodeWithConnection":
        case "setNodeHidden":
        case "setNodeExported":
        case "setNodeMinimal":
        case "renameNode":
        case "makeClipSignalGraphUnique":
        case "renameSubgraphPort":
        case "reorderNodes":
        case "addStroke":
        case "removeStroke":
        case "removeStrokes":
        case "clearStrokes":
            return true

        // The fit chords: always a commit.
        case "resizeNodes": return true
        // Align / distribute (#852): one press, one entry.
        case "arrangeNodes": return true
    }
}

export function getActionLabel(action: NodeGraphAction): string {
    if (frameActionPolicy.owns(action)) return frameActionPolicy.label(action)
    switch (action.type) {
        case "addNode":
            return `Add ${action.node.label || action.node.type}`
        case "addNodes":
            if (action.label) return action.label
            return action.nodes.length === 1
                ? `Add ${action.nodes[0].label || action.nodes[0].type}`
                : `Add ${action.nodes.length} nodes`
        case "removeNodes":
            return action.nodeIds.length === 1 ? "Delete node" : `Delete ${action.nodeIds.length} nodes`
        case "extractFlipbookFrame":
            return action.frames ? "Extract frame" : "Copy frame to board"
        case "importFlipbookFrames":
            return "Import frames"
        case "moveNodes":
            return action.nodeIds.length === 1 ? "Move node" : `Move ${action.nodeIds.length} nodes`
        case "arrangeNodes":
            return action.moves.length === 1 ? "Arrange node" : `Arrange ${action.moves.length} nodes`
        case "resizeNode":
            return "Resize node"
        case "resizeNodes": {
            const n = action.resizes.length + (action.scales?.length ?? 0)
            if (n === 1) return action.resizes.length === 1 ? "Resize node" : "Scale frame"
            return `Resize ${n} nodes`
        }
        case "rotateNode":
            return "Rotate node"
        case "paramChange":
            return `Change ${action.paramKey}`
        case "layerOp":
            return action.label ?? "Layer change"
        case "flipbookOp":
            return action.label ?? "Frame change"
        case "addConnection":
            return "Add connection"
        case "replaceConnection":
            return "Replace connection"
        case "addNodeWithConnection":
            return `Add ${action.node.label || action.node.type}`
        case "removeConnections":
            return action.connectionIds.length === 1 ? "Delete connection" : `Delete ${action.connectionIds.length} connections`
        case "selectNodes":
        case "selectConnections":
        case "clearSelection":
            return "Selection change"
        case "setGraph":
            return action.label || "Graph change"
        case "paintStroke":
            return "Paint stroke"
        case "nodeButtonPress":
            return "Button press"
        case "setNodeHidden":
            return action.hidden ? "Hide nodes" : "Unhide nodes"
        case "setNodeExported":
            return action.exported ? "Export node" : "Unexport node"
        case "setNodeMinimal":
            return action.minimal ? "Minimize nodes" : "Expand nodes"
        case "renameNode":
            return "Rename node"
        case "makeClipSignalGraphUnique":
        case "renameSubgraphPort":
            return "Rename port"
        case "reorderNodes":
            return action.direction === "front" ? "Bring to front" : "Send to back"
        case "clonePaintedTextures":
            return "Clone painted textures"
        case "clipboardCopy":
            return "Copy"
        case "addStroke":
            return "Draw stroke"
        case "removeStroke":
            return "Delete stroke"
        case "removeStrokes":
            return action.strokeIds.length === 1 ? "Delete stroke" : `Delete ${action.strokeIds.length} strokes`
        case "moveStrokes":
            return action.strokeIds.length === 1 ? "Move stroke" : `Move ${action.strokeIds.length} strokes`
        case "moveSelection": {
            const total = moveSelectionItemCount(action)
            return total === 1 ? "Move item" : `Move ${total} items`
        }
        case "clearStrokes":
            return "Clear strokes"
    }
}

