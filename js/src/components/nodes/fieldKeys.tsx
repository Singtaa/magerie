// A number field's keys, as Figma's (editing W, Tab jumps to H):
// - Tab commits and opens the next field in reading order, its text
//   selected; Shift+Tab the one before. Round at the ends.
// - Enter commits and Escape drops the typing; either way the editor
//   closes and the field keeps the keys (held), with a focus ring. Then
//   Tab goes on, Enter opens it again, and a typed key opens it with that
//   key. Escape again lets go: the keys go back to what had them when the
//   first field opened, so the board's Escape works after.
// A held field keeps the keys in a hidden TextInput, so the text scope and
// the "a field has the keys" flag keep the board's Tab, Escape and letters
// off it, and focus going anywhere else (a click on the board, on another
// field) lets go, as it would leave any field.
// Tab order is per FieldTabGroup (a panel, a node's parameters); fields
// outside any group share one.
// NodeSliderRow and NumberControl's bar use it; pinned by
// tests/field-tab-keys.test.tsx.

import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react"
import { useKeybindingsCommandsOptional, useScope } from "../../keybindings"
import { View } from "../../primitives"
import { TextInput } from "../TextInput"
import type { FieldKeys, FieldKeysOptions } from "./types"

interface TabEntry {
    /** The field's root view, read for its screen rect. */
    testID: string
    /** Opens its editor. */
    open: () => void
    disabled: () => boolean
}

type FieldGroup = Set<TabEntry>

const loose: FieldGroup = new Set()
const FieldGroupContext = createContext<FieldGroup>(loose)

/** The fields inside take Tab among themselves. */
export function FieldTabGroup({ children }: { children: React.ReactNode }) {
    const group = useMemo<FieldGroup>(() => new Set(), [])
    return <FieldGroupContext.Provider value={group}>{children}</FieldGroupContext.Provider>
}

interface Rect { x: number; y: number; width: number; height: number }

function rectOf(testID: string): Rect | null {
    const el = magerie.findElementByTestId(testID) as { getScreenRect?: () => Rect } | undefined
    const r = el?.getScreenRect?.()
    return r && r.width > 0 && r.height > 0 ? r : null
}

/** Rows top to bottom, each left to right. A field joins a row when its
 *  middle is within half its height of the row's first field's middle. */
function readingOrder<T>(items: { item: T; rect: Rect }[]): T[] {
    const byTop = [...items].sort((a, b) => (a.rect.y + a.rect.height / 2) - (b.rect.y + b.rect.height / 2))
    const rows: { mid: number; items: { item: T; rect: Rect }[] }[] = []
    for (const it of byTop) {
        const mid = it.rect.y + it.rect.height / 2
        const row = rows[rows.length - 1]
        if (row && Math.abs(mid - row.mid) < it.rect.height / 2) row.items.push(it)
        else rows.push({ mid, items: [it] })
    }
    return rows.flatMap(r => r.items.sort((a, b) => a.rect.x - b.rect.x).map(it => it.item))
}

// One field has the keys at a time, so what gets them back is one value:
// what had them when the first field opened, handed on by Tab and by a
// press from one field into the next.
let returnTo: string | undefined
const fieldInputs = new Set<string>()
let fieldSeq = 0

export function useFieldKeys(options: FieldKeysOptions): FieldKeys {
    const rootTestID = useMemo(() => `field-${++fieldSeq}`, [])
    const heldTestID = `${options.editorTestID}-held`
    const group = useContext(FieldGroupContext)
    const optionsRef = useRef(options)
    optionsRef.current = options
    const [held, setHeld] = useState(false)
    const heldRef = useRef(held)
    heldRef.current = held
    // Set when the field lets go on purpose: the hidden input's unmount blur
    // is then not a press elsewhere. Cleared each time it holds again.
    const leavingRef = useRef(false)

    useEffect(() => {
        fieldInputs.add(options.editorTestID)
        fieldInputs.add(heldTestID)
    }, [options.editorTestID, heldTestID])

    const hold = () => {
        leavingRef.current = false
        setHeld(true)
    }
    const unhold = () => {
        if (!heldRef.current) return
        leavingRef.current = true
        setHeld(false)
    }

    const entryRef = useRef<TabEntry | null>(null)
    if (!entryRef.current) {
        entryRef.current = {
            testID: rootTestID,
            open: () => { unhold(); optionsRef.current.open() },
            disabled: () => !!optionsRef.current.disabled,
        }
    }
    useEffect(() => {
        const entry = entryRef.current!
        group.add(entry)
        return () => { group.delete(entry) }
    }, [group])

    const nextField = (dir: 1 | -1): TabEntry | null => {
        const shown = [...group]
            .filter(e => e === entryRef.current || !e.disabled())
            .map(e => ({ item: e, rect: rectOf(e.testID) }))
            .filter((e): e is { item: TabEntry; rect: Rect } => e.rect !== null)
        const order = readingOrder(shown)
        const at = order.indexOf(entryRef.current!)
        if (at < 0 || order.length < 2) return null
        return order[(at + dir + order.length) % order.length]
    }

    const press = (key: "Tab" | "Enter" | "Escape", shift: boolean) => {
        const o = optionsRef.current
        const editing = o.isEditing
        if (key === "Tab") {
            const next = nextField(shift ? -1 : 1)
            if (next) {
                if (editing) o.commit()
                else unhold()
                next.open()
                return
            }
            if (!editing) return
        }
        if (editing) {
            if (key === "Escape") o.cancel()
            else o.commit()
            hold()
            return
        }
        if (key === "Enter") {
            unhold()
            o.open()
            return
        }
        // Escape, held: let go.
        unhold()
        const id = returnTo
        returnTo = undefined
        if (id && magerie.findElementByTestId(id)) magerie.setFocusByTestId?.(id)
    }
    const pressRef = useRef(press)
    pressRef.current = press

    const start = () => {
        const was = magerie.getFocusedTestId?.()
        // From another field, the keys go back where that one's would.
        if (!was || !fieldInputs.has(was)) returnTo = was
        unhold()
        optionsRef.current.open()
    }

    const onEditKeyDown = (e: { key: string; shiftKey?: boolean }) => {
        if (e.key === "Tab" || e.key === "Enter" || e.key === "Escape") press(e.key, !!e.shiftKey)
    }

    // The field's keys are the text scope's, over the board's Tab and Escape.
    const { isEditing } = options
    const hasKeys = isEditing || held
    useScope("text", hasKeys)
    const keybindings = useKeybindingsCommandsOptional()
    useEffect(() => {
        if (!hasKeys || !keybindings) return
        const ids: string[] = []
        const chords: Array<[string, "Tab" | "Enter" | "Escape", boolean]> = [
            ["Tab", "Tab", false],
            ["Shift+Tab", "Tab", true],
            ["Enter", "Enter", false],
            ["Escape", "Escape", false],
        ]
        for (const [shortcut, key, shift] of chords) {
            const id = `${rootTestID}-${shortcut}`
            keybindings.registerCallbackShortcut({
                shortcut,
                id,
                callback: () => pressRef.current(key, shift),
                suppressInTextInput: false,
                scope: "text",
            })
            ids.push(id)
        }
        return () => { for (const id of ids) keybindings.unregisterCallbackShortcut(id) }
    }, [hasKeys])

    const heldInput = held ? (
        <View style={{ position: "absolute", left: 0, top: 0, width: 1, height: 1, opacity: 0, pointerEvents: "none" }}>
        <TextInput
            testID={heldTestID}
            value=""
            autoFocus
            onChangeText={(text) => {
                if (!text) return
                unhold()
                optionsRef.current.open(text)
            }}
            onKeyDown={onEditKeyDown}
            onBlur={() => {
                // Focus went elsewhere: the field lets go, the keys stay
                // where they went.
                if (leavingRef.current) return
                leavingRef.current = true
                setHeld(false)
            }}
            style={{ width: 1, height: 1 }}
        />
        </View>
    ) : null

    return { rootTestID, held, heldInput, start, onEditKeyDown }
}
