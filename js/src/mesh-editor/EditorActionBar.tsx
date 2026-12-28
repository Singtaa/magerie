// The 3D and Skeleton editors' Action Bar (Action Bar 2, phase 4): the
// board's bar, drawn over the editor, holding the editor's own slots
// (workspace.viewBars.mesh / .skeleton, one per kind of editor per document).
// A digit replays a bound command on the selection then, Cmd+Alt+digit binds
// the last command (after a stroke on the model, the Paint tool), Cmd+digit
// keeps the tool in hand. Selection slots wait until the bar has been tried.
// The editor feeds the bar the pointer from its root's capture-phase move,
// as the board does, so it rises on a rest at the bottom edge.

import React, { useCallback, useMemo } from "react"
import { ActionBar, useEditorBarPointer, useViewBar } from "../action-bar"
import type { ActionBarSlot, ReplayableCommand, ToolSlot, ToolSlotHost, ViewBarKeys, ViewBarStore } from "../action-bar"
import { replayMeshCommand } from "./meshCommands"
import type { MeshEditTool, MeshEditorController } from "./types"

/** The low-left readouts reach this far in from the editor's left edge: a
 *  raised bar whose left end comes nearer covers them, so the triangle count
 *  hides under it, and the view chip and the joint card sit above it. */
const LOW_LEFT_WIDTH = 92

const TOOL_LABELS: Record<MeshEditTool, string> = {
    select: "Select", move: "Move", rotate: "Rotate", scale: "Scale", paint: "Paint", weights: "Weights",
}

interface EditorBarOptions {
    kind: "mesh" | "skeleton"
    store: ViewBarStore | undefined
    editor: MeshEditorController
    onBarKeys?: (keys: ViewBarKeys | null) => void
}

/** The bar and the root's pointer handlers that feed it. */
export function useEditorBar({ kind, store, editor, onBarKeys }: EditorBarOptions) {
    const at = useEditorBarPointer({ rootID: "mesh-editor", barID: "mesh-editor-action-bar", lowLeftWidth: LOW_LEFT_WIDTH })
    const editorRef = React.useRef(editor)
    editorRef.current = editor

    // The tool in hand: the Joint tool's or the editor's.
    const capture = useCallback((): ActionBarSlot | null => {
        const e = editorRef.current
        if (e.laser) return null
        if (kind === "skeleton") return e.jointTool ? { kind: "tool", tool: "joint", label: "Joint" } : { kind: "tool", tool: "select", label: "Select" }
        return { kind: "tool", tool: e.tool, label: TOOL_LABELS[e.tool] }
    }, [kind])
    const recallTool = useCallback((slot: ToolSlot) => {
        const e = editorRef.current
        if (kind === "skeleton") e.setJointTool(slot.tool === "joint")
        else if (slot.tool in TOOL_LABELS) e.setTool(slot.tool as MeshEditTool)
    }, [kind])
    // After a stroke on the model, Cmd+Alt+digit keeps the Paint tool.
    const toolSlots = useMemo<ToolSlotHost | undefined>(() => kind === "mesh" ? {
        capture: () => editorRef.current.tool === "paint" ? { kind: "tool", tool: "paint", label: "Paint" } : null,
        recall: recallTool,
    } : undefined, [kind, recallTool])
    const replay = useCallback((command: ReplayableCommand) => {
        const view = editorRef.current.viewRef.current
        if (!view) return { ok: false, refusal: `${command.title} can't run here.` }
        return replayMeshCommand(view, command)
    }, [])

    const bar = useViewBar({
        store: store ?? null,
        replay,
        example: kind === "mesh" ? "Extrude" : undefined,
        name: kind === "mesh" ? "The 3D editor" : "The Skeleton editor",
        toolSlots,
        capture,
        recallOther: slot => { if (slot.kind === "tool") recallTool(slot) },
        onKeys: onBarKeys,
        // A number typed into a live op, or a fly: the digits are the view's.
        live: () => {
            const view = editorRef.current.viewRef.current
            return !(view?.takesNumber() || view?.isNavigating())
        },
    })

    const element = store ? (
        <ActionBar
            testID="mesh-editor-action-bar"
            onUpChange={at.onUpChange}
            data={bar.data}
            onRecallSlot={bar.keys.recall}
            onClearSlot={bar.clear}
            triggered={bar.triggered ?? undefined}
            assigned={bar.assigned ?? undefined}
            pointerFeed={at.feed}
        />
    ) : null
    return { element, onPointerMoveCapture: at.onPointerMoveCapture, onPointerLeave: at.onPointerLeave, pointer: at.pointer, reach: at.reach }
}
