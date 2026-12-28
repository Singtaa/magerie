// The Scene editor's Action Bar (Action Bar 2, phase 5): the board's bar
// over the editor, holding the scene's own slots (workspace.viewBars.scene,
// one per document). A digit replays a bound command on the objects
// selected then, Cmd+Alt+digit binds the last one run (Show, Hide, Key; the
// rest of the scene's ops once they undo natively). The editor has no
// tools yet, so Cmd+digit says there is nothing to keep; selection slots
// are one question for every editor, after the bar has been tried.
// Over a docked timeline the bar rises only from the window's very edge,
// and never during a scrub or a key drag.

import React, { useCallback } from "react"
import { ActionBar, REVEAL, useEditorBarPointer, useViewBar } from "../action-bar"
import type { ReplayableCommand, ViewBarKeys, ViewBarStore } from "../action-bar"
import { replaySceneCommand } from "./sceneCommands"
import type { SceneEditorController } from "./types"

const SCENE_BAR_ID = "scene-editor-action-bar"
/** The low-left readout reaches this far in from the editor's left edge: a
 *  raised bar whose left end comes nearer covers it, so it rises above. */
const LOW_LEFT_WIDTH = 92

interface SceneBarOptions {
    store: ViewBarStore | undefined
    editor: SceneEditorController
    onBarKeys?: (keys: ViewBarKeys | null) => void
    /** A timeline is docked at the bottom. */
    docked: boolean
    /** A scrub or key drag in it is under way. */
    busy: boolean
}

export function useSceneBar({ store, editor, onBarKeys, docked, busy }: SceneBarOptions) {
    const at = useEditorBarPointer({ rootID: "scene-editor", barID: SCENE_BAR_ID, lowLeftWidth: LOW_LEFT_WIDTH })
    const editorRef = React.useRef(editor)
    editorRef.current = editor
    const replay = useCallback((command: ReplayableCommand) => {
        const e = editorRef.current
        const nodeId = e.session?.nodeId
        if (!nodeId) return { ok: false, refusal: `${command.title} can't run here.` }
        return replaySceneCommand(e.getLog(), nodeId, e.selection, command)
    }, [])
    const bar = useViewBar({
        store: store ?? null,
        replay,
        example: "Hide",
        name: "The Scene editor",
        nothingToKeep: "The Scene editor has no tools to keep yet.",
        onKeys: onBarKeys,
        // A fly: the digits are the view's.
        live: () => !(editorRef.current.viewRef.current?.isNavigating() ?? false),
    })
    const element = store ? (
        <ActionBar
            testID={SCENE_BAR_ID}
            onUpChange={at.onUpChange}
            data={bar.data}
            onRecallSlot={bar.keys.recall}
            onClearSlot={bar.clear}
            triggered={bar.triggered ?? undefined}
            assigned={bar.assigned ?? undefined}
            pointerFeed={at.feed}
            revealZone={docked ? REVEAL.edgeZone : undefined}
            heldDown={busy}
        />
    ) : null
    return { element, onPointerMoveCapture: at.onPointerMoveCapture, onPointerLeave: at.onPointerLeave, pointer: at.pointer, reach: at.reach }
}
