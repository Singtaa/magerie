// The Scene editor's state: which Scene node is open, its selection and
// whether the Hierarchy shows. App state, not node state: the app holds one
// controller and renders SceneEditor over the board while a session is
// open. An eye change is one step in the document's journal
// (sceneEyes.ts).

import { useCallback, useMemo, useRef, useState } from "react"
import type { MeshCamera, MeshViewElement } from "../magerie"
import { sceneEyeStep } from "./sceneEyes"
import { noteSceneEdit, shownCommand } from "./sceneCommands"
import type { SceneEditorController, SceneEditorNode, SceneEditorSession, SceneEditorTool, UseSceneEditorOptions } from "./types"

export function useSceneEditor(options: UseSceneEditorOptions = {}): SceneEditorController {
    const [session, setSession] = useState<SceneEditorSession | null>(null)
    const [selection, setSelectionState] = useState<readonly number[]>([])
    const [hierarchyOpen, setHierarchyOpenState] = useState(true)
    const [tool, setToolState] = useState<SceneEditorTool>("select")
    const [laser, setLaser] = useState(false)
    const viewRef = useRef<MeshViewElement | null>(null)
    const sessionRef = useRef(session)
    sessionRef.current = session
    const optionsRef = useRef(options)
    optionsRef.current = options

    const editNode = useCallback((node: SceneEditorNode) => {
        const camera = (node.params as { camera?: Partial<MeshCamera> } | undefined)?.camera
        setSelectionState([])
        setToolState("select")
        setLaser(false)
        setSession({ nodeId: node.id, label: node.label || "Scene", camera })
    }, [])
    const leave = useCallback(() => {
        const current = sessionRef.current
        if (!current) return
        const camera = viewRef.current?.getCamera() ?? null
        optionsRef.current.onLeave?.(current.nodeId, camera)
        setSession(null)
        setSelectionState([])
    }, [])
    const setSelection = useCallback((objects: readonly number[]) => setSelectionState(prev =>
        prev.length === objects.length && prev.every((v, i) => v === objects[i]) ? prev : [...objects]), [])
    const setHierarchyOpen = useCallback((open: boolean) => setHierarchyOpenState(open), [])
    const setTool = useCallback((next: SceneEditorTool) => {
        setToolState(next)
        setLaser(false)
    }, [])
    const setShown = useCallback((set: ReadonlyArray<{ object: number; shown: boolean }>) => {
        const nodeId = sessionRef.current?.nodeId
        if (!nodeId) return false
        const log = optionsRef.current.getLog?.() ?? null
        // All shown or all hidden is Show or Hide, for the Action Bar; a solo is neither.
        const command = set.length > 0 && set.every(s => s.shown === set[0].shown) ? shownCommand(set[0].shown) : null
        return noteSceneEdit(log, command, () => sceneEyeStep(log, nodeId, set))
    }, [])
    const undo = useCallback(() => optionsRef.current.onUndo?.(), [])
    const getLog = useCallback(() => optionsRef.current.getLog?.() ?? null, [])
    const redo = useCallback(() => optionsRef.current.onRedo?.(), [])

    return useMemo(() => ({
        session, selection, hierarchyOpen, tool, laser, editNode, leave, setSelection, setHierarchyOpen, setTool, setLaser, setShown, undo, redo, getLog, viewRef,
    }), [session, selection, hierarchyOpen, tool, laser, editNode, leave, setSelection, setHierarchyOpen, setTool, setShown, undo, redo, getLog])
}
