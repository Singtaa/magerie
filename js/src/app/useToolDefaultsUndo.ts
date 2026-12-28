// #992: a next-shape or next-text default written by a committed style edit
// rides that edit's undo entry. Undo puts back the fields it changed, redo
// writes them again; a field rewritten since (a swatch, a later edit) stays.

import { useEffect, useMemo, useRef } from "react"
import type { Action, ActionLog } from "../actions"
import type { VectorPathStyle } from "../graph-model"
import type { TextToolDefaults } from "../node-graph"

type Fields = Record<string, unknown>
/** Only the changed fields; undefined is absent. */
interface Change { before: Fields; after: Fields }

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b)

function diff(prev: Fields, next: Fields): Change | null {
    const before: Fields = {}
    const after: Fields = {}
    let changed = false
    for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) {
        if (same(prev[k], next[k])) continue
        before[k] = prev[k]
        after[k] = next[k]
        changed = true
    }
    return changed ? { before, after } : null
}

/** `cur` with `to` written wherever it still holds `from`; null if nowhere. */
function swap(cur: Fields, from: Fields, to: Fields): Fields | null {
    let next: Fields | null = null
    for (const k of Object.keys(from)) {
        if (!same(cur[k], from[k])) continue
        next ??= { ...cur }
        if (to[k] === undefined) delete next[k]
        else next[k] = to[k]
    }
    return next
}

export interface ToolDefaultsWriters {
    /** `entry`: the undo entry the edit appended, null for none. */
    writeVectorStyle: (update: (cur: VectorPathStyle) => VectorPathStyle, entry: Action | null) => void
    writeTextDefaults: (patch: Partial<TextToolDefaults>, entry: Action | null) => void
}

export function useToolDefaultsUndo(
    log: ActionLog,
    vectorStyle: VectorPathStyle,
    setVectorStyle: (style: VectorPathStyle) => void,
    textDefaults: TextToolDefaults,
    patchTextDefaults: (patch: Partial<TextToolDefaults>) => void,
): ToolDefaultsWriters {
    // Written through at once: the props trail a render.
    const live = useRef({ vectorStyle, textDefaults, setVectorStyle, patchTextDefaults })
    live.current = { vectorStyle, textDefaults, setVectorStyle, patchTextDefaults }
    const changes = useRef(new Map<string, { vector?: Change; text?: Change }>())

    const writers = useMemo(() => {
        const setVector = (next: VectorPathStyle) => {
            live.current.vectorStyle = next
            live.current.setVectorStyle(next)
        }
        const patchText = (patch: Partial<TextToolDefaults>) => {
            live.current.textDefaults = { ...live.current.textDefaults, ...patch }
            live.current.patchTextDefaults(patch)
        }
        const record = (entry: Action | null, kind: "vector" | "text", change: Change | null) => {
            if (entry && change) changes.current.set(entry.id, { ...changes.current.get(entry.id), [kind]: change })
        }
        return {
            setVector,
            patchText,
            writeVectorStyle(update: (cur: VectorPathStyle) => VectorPathStyle, entry: Action | null) {
                const cur = live.current.vectorStyle
                const next = update(cur)
                record(entry, "vector", diff(cur as unknown as Fields, next as unknown as Fields))
                setVector(next)
            },
            writeTextDefaults(patch: Partial<TextToolDefaults>, entry: Action | null) {
                const cur = live.current.textDefaults
                record(entry, "text", diff(cur as unknown as Fields, { ...cur, ...patch }))
                patchText(patch)
            },
        }
    }, [])

    useEffect(() => log.subscribe(e => {
        if (e.type === "evicted") {
            changes.current.delete(e.action.id)
            return
        }
        if (e.type !== "undone" && e.type !== "redone") return
        const c = changes.current.get(e.action.id)
        if (!c) return
        const [from, to] = e.type === "undone" ? ["after", "before"] as const : ["before", "after"] as const
        if (c.vector) {
            const next = swap(live.current.vectorStyle as unknown as Fields, c.vector[from], c.vector[to])
            if (next) writers.setVector(next as unknown as VectorPathStyle)
        }
        if (c.text) {
            const next = swap(live.current.textDefaults as unknown as Fields, c.text[from], c.text[to])
            if (next) writers.patchText(next as Partial<TextToolDefaults>)
        }
    }), [log, writers])

    return writers
}
