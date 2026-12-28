// The Effect editor's state: which Effect node is open, the picked part and
// the preview's motion, light and transport. App state, not node state: the
// app holds one controller and renders EffectEditor over the board while a
// session is open. Edits are steps in the document's journal
// (node-graph's effectOpStep and effectDragStep).

import { useCallback, useMemo, useRef, useState } from "react"
import type { MeshViewElement, SceneLightPreset } from "../magerie"
import type { EffectEditorController, EffectEditorNode, EffectEditorSession, EffectPartKey, EffectPreviewMotion, UseEffectEditorOptions } from "./types"

export function useEffectEditor(options: UseEffectEditorOptions = {}): EffectEditorController {
    const [session, setSession] = useState<EffectEditorSession | null>(null)
    const [part, setPartState] = useState<EffectPartKey | null>(null)
    const [motion, setMotionState] = useState<EffectPreviewMotion>("still")
    // Effects are judged at dusk and at night (effect-node.md 3).
    const [light, setLightState] = useState<SceneLightPreset>("dusk")
    const [playing, setPlayingState] = useState(true)
    const viewRef = useRef<MeshViewElement | null>(null)
    const optionsRef = useRef(options)
    optionsRef.current = options

    const editNode = useCallback((node: EffectEditorNode) => {
        setPartState({ kind: "emitter", index: 0 })
        setPlayingState(true)
        setSession({ nodeId: node.id, label: node.label || "Effect" })
    }, [])
    const leave = useCallback(() => {
        setSession(null)
        setPartState(null)
    }, [])
    const setPart = useCallback((p: EffectPartKey | null) => setPartState(p), [])
    const setMotion = useCallback((m: EffectPreviewMotion) => setMotionState(m), [])
    const setLight = useCallback((l: SceneLightPreset) => setLightState(l), [])
    const setPlaying = useCallback((p: boolean) => setPlayingState(p), [])
    const undo = useCallback(() => optionsRef.current.onUndo?.(), [])
    const redo = useCallback(() => optionsRef.current.onRedo?.(), [])
    const getLog = useCallback(() => optionsRef.current.getLog?.() ?? null, [])

    return useMemo(() => ({
        session, part, motion, light, playing, editNode, leave, setPart, setMotion, setLight, setPlaying, undo, redo, getLog, viewRef,
    }), [session, part, motion, light, playing, editNode, leave, setPart, setMotion, setLight, setPlaying, undo, redo, getLog])
}
