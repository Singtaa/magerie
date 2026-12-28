// With `onRename`, a double-click edits inline (editSession key,
// skipNextBlurRef, Escape in the text scope, and an EditBackdrop cut around the
// field). While editing it is a normal field: a click sets the caret and a
// drag selects; only Enter, Escape or a click outside end it. Enter and
// Escape give the keys back to what had them when the edit opened (the board,
// the panel), as NumberControl's typed edit does. A single click on the label
// falls through to the row's Pressable.

import React, { useCallback, useEffect, useRef, useState } from "react"
import { View } from "../../primitives"
import { Text } from "../../primitives"
import { TextInput } from "../TextInput"
import { Pressable } from "../Pressable"
import { useAppOverlay } from "../AppOverlay"
import { useColors, useTypography } from "../../theme"
import { useKeybindingsCommandsOptional, useScope, useTextInputFocusAhead } from "../../keybindings"
import type { PointerEvent } from "../../styles"
import { pressTime, isDoublePress } from "../../utils"
import type { PressTime } from "../../utils"
import { EditBackdrop } from "./EditBackdrop"
import type { NodeListRowLabelProps } from "./types"

/** Two clicks this close are a double-click, which opens the edit. */
export const NODE_LIST_DOUBLE_CLICK_MS = 400

export function NodeListRowLabel({
    testID,
    editTestID,
    name,
    onRename,
    editTrigger,
    fontSize,
    color,
    display,
}: NodeListRowLabelProps) {
    const colors = useColors()
    const typo = useTypography()
    const appOverlay = useAppOverlay()

    const [isEditing, setIsEditing] = useState(false)
    const [editValue, setEditValue] = useState("")
    // React key: a fresh native element per session (autoFocus is mount-time).
    const [editSession, setEditSession] = useState(0)

    const committedRef = useRef(false)
    // Swallows the unmount blur of an intentional close.
    const skipNextBlurRef = useRef(false)
    // The press's own time (onPressIn): the click itself carries no event.
    const pressAtRef = useRef<PressTime | null>(null)
    const lastClickTimeRef = useRef<PressTime | null>(null)
    const focusBeforeRef = useRef<string | undefined>(undefined)

    const resolvedFontSize = fontSize ?? typo.fontSizeLg
    const resolvedColor = color ?? colors.text
    const resolvedEditTestID = editTestID ?? (testID ? `${testID}-input` : undefined)

    const focusAhead = useTextInputFocusAhead()
    const startEditing = useCallback(() => {
        if (!onRename) return
        const was = magerie.getFocusedTestId?.()
        focusBeforeRef.current = was === resolvedEditTestID ? undefined : was
        committedRef.current = false
        setEditValue(name)
        setEditSession(s => s + 1)
        setIsEditing(true)
        focusAhead()
    }, [name, onRename, focusAhead, resolvedEditTestID])

    // A row that handles its own presses (a list's drag) sees the
    // double-click and opens the edit with a new value.
    const lastTriggerRef = useRef(editTrigger)
    useEffect(() => {
        if (editTrigger === lastTriggerRef.current) return
        lastTriggerRef.current = editTrigger
        if (editTrigger) startEditing()
    }, [editTrigger, startEditing])

    const commitEdit = useCallback(() => {
        if (committedRef.current) return
        committedRef.current = true
        skipNextBlurRef.current = true
        const trimmed = editValue.trim()
        if (trimmed && trimmed !== name && onRename) {
            onRename(trimmed)
        }
        setIsEditing(false)
    }, [editValue, name, onRename])

    const cancelEdit = useCallback(() => {
        // The unmount blur of an intentional close, or the second pass of
        // Escape/commit.
        if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false
            return
        }
        if (committedRef.current) return
        committedRef.current = true
        skipNextBlurRef.current = true
        setIsEditing(false)
    }, [])

    const handBackFocus = useCallback(() => {
        const id = focusBeforeRef.current
        focusBeforeRef.current = undefined
        if (id && magerie.findElementByTestId(id)) magerie.setFocusByTestId?.(id)
    }, [])

    const cancelByKey = useCallback(() => { cancelEdit(); handBackFocus() }, [cancelEdit, handBackFocus])

    const handleEditKeyDown = useCallback((e: { key: string }) => {
        if (e.key === "Escape") cancelByKey()
        else if (e.key === "Enter") { commitEdit(); handBackFocus() }
    }, [commitEdit, cancelByKey, handBackFocus])

    // In the text scope, as the node controls, so node-delete or deselect
    // don't eat Escape.
    const keybindings = useKeybindingsCommandsOptional()
    const escIdRef = useRef(`node-list-label-esc-${Math.random().toString(36).slice(2)}`)
    const cancelByKeyRef = useRef(cancelByKey)
    cancelByKeyRef.current = cancelByKey
    // The editor is a field from the press that opens it: its Escape is the
    // text scope's.
    useScope("text", isEditing)
    useEffect(() => {
        if (!isEditing || !keybindings) return
        keybindings.registerCallbackShortcut({
            shortcut: "Escape",
            id: escIdRef.current,
            callback: () => cancelByKeyRef.current(),
            suppressInTextInput: false,
            scope: "text",
        })
        return () => keybindings.unregisterCallbackShortcut(escIdRef.current)
    }, [isEditing])

    // Click-outside commit. Without an AppOverlayProvider (bare test harness)
    // only a blur to another focusable commits.
    const commitEditRef = useRef(commitEdit)
    commitEditRef.current = commitEdit
    const ownsOverlayRef = useRef(false)
    useEffect(() => {
        if (!isEditing || !appOverlay) return
        ownsOverlayRef.current = true
        appOverlay.setOverlay(
            <EditBackdrop
                key={editSession}
                testID="node-list-label-edit-backdrop"
                fieldTestID={resolvedEditTestID}
                onPressOutside={() => commitEditRef.current()}
            />
        )
        return () => {
            if (ownsOverlayRef.current) {
                ownsOverlayRef.current = false
                appOverlay.setOverlay(null)
            }
        }
    }, [isEditing, appOverlay, editSession, resolvedEditTestID])

    const handlePressIn = useCallback((e: PointerEvent) => { pressAtRef.current = pressTime(e) }, [])
    const handlePress = useCallback(() => {
        if (!onRename) return
        const now = pressAtRef.current ?? pressTime()
        pressAtRef.current = null
        if (isDoublePress(lastClickTimeRef.current, now, NODE_LIST_DOUBLE_CLICK_MS)) {
            lastClickTimeRef.current = null
            startEditing()
        } else {
            lastClickTimeRef.current = now
        }
    }, [onRename, startEditing])

    if (isEditing) {
        return (
            <View style={{ flex: 1 }} onPointerDown={(e: PointerEvent) => e.stopPropagation()}>
                <TextInput
                    key={editSession}
                    testID={resolvedEditTestID}
                    value={editValue}
                    onChangeText={setEditValue}
                    onKeyDown={handleEditKeyDown}
                    onBlur={cancelEdit}
                    selection={{ start: 0, end: editValue.length }}
                    autoFocus
                    style={{
                        fontSize: resolvedFontSize,
                        color: colors.text,
                        height: 24,
                        paddingHorizontal: 4,
                        backgroundColor: colors.backgroundSecondary,
                        borderRadius: 4,
                    }}
                />
            </View>
        )
    }

    return (
        <Pressable onPressIn={handlePressIn} onPress={handlePress} style={{ flex: 1 }}>
            {display ? <View testID={testID}>{display(name)}</View> : <Text
                testID={testID}
                style={{
                    fontSize: resolvedFontSize,
                    color: resolvedColor,
                    textOverflow: "ellipsis",
                }}
                numberOfLines={1}
            >
                {name}
            </Text>}
        </Pressable>
    )
}
