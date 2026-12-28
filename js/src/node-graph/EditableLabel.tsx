// Double-click-to-edit label for node titles and Subgraph port / asset rows.
// Single clicks belong to selection and drag; blur or Enter commits, Escape
// cancels. `testID` is on both the Text and the TextInput.

import React, { memo, useRef, useCallback, useEffect, useState } from "react"
import { View, Pressable, Text, TextInput } from "../components"
import { useColors } from "../theme"
import { useScope, useShortcut } from "../keybindings"
import type { TextStyle, PointerEvent } from "../styles"
import { pressTime, isDoublePress } from "../utils"
import type { PressTime } from "../utils"

/** Also read by Node.tsx's title double-click. */
export const DOUBLE_CLICK_MS = 350

interface EditableLabelProps {
    value: string
    /** Only when the trimmed draft differs from `value`. */
    onChange?: (next: string) => void
    style: Record<string, unknown>
    testID: string
    /** Default: true when onChange is given. */
    enabled?: boolean
    onEditingChange?: (editing: boolean) => void
    /** Display-mode pointer events bubble: a click on the title pill still
     *  drags the node. Edit mode always absorbs them. */
    dragPassthrough?: boolean
    /** A change to non-zero opens the editor (F2). */
    editTrigger?: number
}

export const EditableLabel = memo(function EditableLabel({
    value,
    onChange,
    style,
    testID,
    enabled,
    onEditingChange,
    dragPassthrough,
    editTrigger,
}: EditableLabelProps) {
    const editable = enabled !== false && !!onChange
    const [editing, setEditing] = useState(false)
    const [draft, setDraft] = useState(value)
    const committedRef = useRef(false)
    const commitGuardTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const lastPressRef = useRef<PressTime | null>(null)
    // The commit guard's timer goes with the label (#897).
    useEffect(() => () => {
        if (commitGuardTimer.current !== null) clearTimeout(commitGuardTimer.current)
    }, [])

    // Not while editing: an undo must not clobber the draft.
    useEffect(() => {
        if (!editing) setDraft(value)
    }, [value, editing])

    useEffect(() => {
        if (!editing) return
        const t = setTimeout(() => {
            magerie?.setFocusByTestId?.(testID)
        }, 16)
        return () => clearTimeout(t)
    }, [editing, testID])

    useEffect(() => {
        onEditingChange?.(editing)
    }, [editing, onEditingChange])

    // Escape's unmount fires a trailing onBlur; this ref, set in render, is
    // already false by then, so commit() bails.
    const editingRef = useRef(editing)
    editingRef.current = editing

    const commit = useCallback(() => {
        if (committedRef.current) return
        if (!editingRef.current) return
        committedRef.current = true
        const trimmed = draft.trim()
        if (trimmed && trimmed !== value && onChange) onChange(trimmed)
        setEditing(false)
        // Guards against blur + Enter both committing.
        if (commitGuardTimer.current !== null) clearTimeout(commitGuardTimer.current)
        commitGuardTimer.current = setTimeout(function releaseCommitGuard() {
            commitGuardTimer.current = null
            committedRef.current = false
        }, 0)
    }, [draft, value, onChange])

    const cancel = useCallback(() => {
        setDraft(value)
        setEditing(false)
    }, [value])

    // Global, because between setEditing(true) and the focus effect no input
    // is focused and GRAPH_CANCEL would eat Escape. `enabled: editing` since
    // shortcut callbacks always consume. The editor is the text scope while
    // it edits, so its Escape ranks over every overlay's.
    useScope("text", editing)
    useShortcut("Escape", cancel, {
        enabled: editing,
        suppressInTextInput: false,
        scope: "text",
    })

    // On pointer-down, not Pressable's onPress: in the title pill, useDrag
    // captures the pointer and the up never reaches the Pressable.
    const handlePointerDownPress = useCallback((e: PointerEvent) => {
        if (!editable || e.button !== 0) return
        if (!dragPassthrough) e.stopPropagation()
        const now = pressTime(e)
        const double = isDoublePress(lastPressRef.current, now, DOUBLE_CLICK_MS)
        lastPressRef.current = double ? null : now
        if (double) setEditing(true)
    }, [editable, dragPassthrough])

    // The mount value does not open it.
    const lastEditTriggerRef = useRef(editTrigger)
    useEffect(() => {
        if (!editable) return
        if (editTrigger === undefined || editTrigger === 0) return
        if (editTrigger === lastEditTriggerRef.current) return
        lastEditTriggerRef.current = editTrigger
        setEditing(true)
    }, [editable, editTrigger])

    if (!editable || !editing) {
        return (
            <Pressable
                // Without dragPassthrough, stop propagation: on a port row a click
                // would drag the node and a double-click enter the subgraph.
                onPointerDown={editable ? handlePointerDownPress : undefined}
            >
                <Text testID={testID} style={style as never}>{value}</Text>
            </Pressable>
        )
    }

    // Stops pointer events after the TextInput's own handling, or a
    // double-click in the field enters the subgraph and a drag moves the node.
    return (
        <View
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            onPointerMove={(e: PointerEvent) => e.stopPropagation()}
            onPointerUp={(e: PointerEvent) => e.stopPropagation()}
        >
            <TextInput
                testID={testID}
                value={draft}
                onChangeText={setDraft}
                onBlur={commit}
                onKeyDown={(e: { key: string }) => {
                    if (e.key === "Enter") commit()
                    else if (e.key === "Escape") cancel()
                }}
                // Read on focus only, so typing moves the cursor normally.
                selection={{ start: 0, end: draft.length }}
                style={style as never}
            />
        </View>
    )
})