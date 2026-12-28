// Text tool state + handlers. The texts are the Frame member store's mirror of
// the document's annotations.texts, as the paths are (a ref for the stable
// handlers), so an undo shows them in the render that hands it down. Every mutation records one undoable NodeGraphAction, except a
// freshly placed object, held locally until its first commit: place + type is
// ONE undo entry, and an empty placement leaves no history.

import { useCallback, useRef } from "react"
import { useMirroredProp } from "../hooks/propMirror"
import type { FrameMemberStore } from "./types"
import type { TextObject } from "../../graph-model"
import type { NodeGraphAction } from "../types"
import type { ChangePhase } from "../../utils"
import type { TextStylePatch, UseTextToolResult } from "../hooks/types"

export function useTextTool(
    /** The Frame member store (its texts, their selection, the edited one),
     *  and the graph and gesture hold the texts follow. */
    source: { store: FrameMemberStore; graph: object; texts: TextObject[]; hold: () => boolean },
    emitAction: (action: NodeGraphAction) => void,
    /** A new text joins the Frame at its point on its first commit, tagged
     *  before the action as a drawn path is, so one addTextObject carries both. */
    capture?: { frameAt: (x: number, y: number) => string | null; onJoin: () => void },
): UseTextToolResult {
    const { store } = source
    const texts = useMirroredProp(store.lists.texts, source.graph, source.texts, source.hold)
    const setTexts = store.lists.texts.set
    const textsRef = useRef(texts)
    textsRef.current = texts

    // The selection is read where it renders something (useFrameBoard, the
    // Frame's layers); this hook reads it at event time, so it does not
    // subscribe the board that calls it.
    const { setSelectedTexts: setSelectedTextObjectIds, setEditingText: setEditingTextId } = store
    const { texts: selectedTextObjectIdsRef, editingText: editingTextIdRef } = store.selectionRefs

    // Placed-but-not-yet-committed ids: a fresh object is held locally with no
    // history entry until its first commit.
    const pendingNewTextIdsRef = useRef<Set<string>>(new Set())

    const emitRef = useRef(emitAction)
    emitRef.current = emitAction
    const captureRef = useRef(capture)
    captureRef.current = capture

    const handleTextCreate = useCallback((obj: TextObject) => {
        pendingNewTextIdsRef.current.add(obj.id)
        setTexts(prev => [...prev, obj])
        setSelectedTextObjectIds(new Set([obj.id]))
        setEditingTextId(obj.id)
    }, [])

    const handleTextBeginEdit = useCallback((id: string) => {
        setSelectedTextObjectIds(new Set([id]))
        setEditingTextId(id)
    }, [])

    const handleTextCommit = useCallback((id: string, text: string) => {
        const isNew = pendingNewTextIdsRef.current.has(id)
        pendingNewTextIdsRef.current.delete(id)
        setEditingTextId(null)
        if (text.trim() === "") {
            setTexts(prev => prev.filter(t => t.id !== id))
            setSelectedTextObjectIds(prev => {
                if (!prev.has(id)) return prev
                const next = new Set(prev); next.delete(id); return next
            })
            if (!isNew) emitRef.current({ type: "removeTextObject", textId: id })
            return
        }
        const obj = isNew ? textsRef.current.find(t => t.id === id) : undefined
        const frameId = obj && !obj.frameId ? captureRef.current?.frameAt(obj.x, obj.y) ?? null : null
        const joined = frameId ? { frameId } : {}
        setTexts(prev => prev.map(t => (t.id === id ? { ...t, text, ...joined } : t)))
        if (frameId) captureRef.current?.onJoin()
        if (isNew) {
            if (obj) emitRef.current({ type: "addTextObject", text: { ...obj, text, ...joined } })
        } else {
            emitRef.current({ type: "updateTextObject", textId: id, text })
        }
    }, [])

    const handleTextMove = useCallback((id: string, x: number, y: number, phase: ChangePhase) => {
        setTexts(prev => prev.map(t => (t.id === id ? { ...t, x, y } : t)))
        if (phase === "commit" && !pendingNewTextIdsRef.current.has(id)) {
            emitRef.current({ type: "updateTextObject", textId: id, x, y })
        }
    }, [])

    const handleTextResize = useCallback((id: string, patch: { x?: number; y?: number; maxWidth?: number; boxHeight?: number; rotation?: number; fontSize?: number; flipX?: boolean }, phase: ChangePhase) => {
        setTexts(prev => prev.map(t => (t.id === id ? { ...t, ...patch } : t)))
        if (phase === "commit" && !pendingNewTextIdsRef.current.has(id)) {
            emitRef.current({ type: "updateTextObject", textId: id, ...patch })
        }
    }, [])

    const handleTextStyle = useCallback((id: string, style: TextStylePatch, phase: ChangePhase) => {
        setTexts(prev => prev.map(t => (t.id === id ? { ...t, ...style } : t)))
        if (phase === "commit" && !pendingNewTextIdsRef.current.has(id)) {
            emitRef.current({ type: "setTextObjectStyle", textId: id, style })
        }
    }, [])

    const handleTextDelete = useCallback((id: string) => {
        const wasNew = pendingNewTextIdsRef.current.has(id)
        pendingNewTextIdsRef.current.delete(id)
        setTexts(prev => prev.filter(t => t.id !== id))
        setSelectedTextObjectIds(prev => {
            if (!prev.has(id)) return prev
            const next = new Set(prev); next.delete(id); return next
        })
        if (editingTextIdRef.current === id) setEditingTextId(null)
        if (!wasNew) emitRef.current({ type: "removeTextObject", textId: id })
    }, [])

    const setTextMembership = useCallback((id: string, m: { frameId?: string; parentId?: string; order?: number }) => {
        setTexts(prev => prev.map(t => {
            if (t.id !== id) return t
            const next = { ...t }
            if ("frameId" in m) { if (m.frameId === undefined) delete next.frameId; else next.frameId = m.frameId }
            if ("parentId" in m) { if (m.parentId === undefined) delete next.parentId; else next.parentId = m.parentId }
            if ("order" in m) { if (m.order === undefined) delete next.order; else next.order = m.order }
            return next
        }))
    }, [])

    const resyncTexts = useCallback(() => {
        setEditingTextId(null)
        pendingNewTextIdsRef.current = new Set()
    }, [])

    return {
        texts,
        textsRef,
        selectedTextObjectIdsRef,
        editingTextIdRef,
        handleTextCreate,
        handleTextBeginEdit,
        handleTextCommit,
        handleTextMove,
        setTexts,
        handleTextResize,
        handleTextStyle,
        handleTextDelete,
        setTextMembership,
        resyncTexts,
    }
}
