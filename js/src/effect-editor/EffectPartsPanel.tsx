// The Effect editor's Parts panel: the effect's parts over editor3d's
// HierarchyPanel, worked the way the 3D editor's Hierarchy is. A click
// picks a part; its eye turns it off and on (an off part makes no particles,
// the light no light, wherever the effect plays); a double-click or Rename
// renames it; its grip drags it up or down (the parts draw in their order);
// its menu has Rename, Duplicate, Show Only and Delete Part; New Part below
// adds one and opens its rename. Every change is one undo step.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, useContextMenu } from "../components"
import type { MenuItemOrSeparator } from "../components"
import { useSizing, useTheme } from "../theme"
import { HierarchyPanel, HierarchyBarButton, buildRows, hierarchyRowKey, soloSet } from "../editor3d"
import type { HierarchyAction, HierarchyItem, HierarchyLit, HierarchyRow } from "../editor3d"
import { effectOpStep } from "../node-graph"
import type { EffectOp } from "../magerie"
import type { ActionLog } from "../actions"
import type { EffectView } from "./effectModel"
import type { EffectPartKey } from "./types"

export interface EffectPartsPanelProps {
    nodeId: string
    model: EffectView | null
    part: EffectPartKey | null
    setPart: (part: EffectPartKey | null) => void
    getLog: () => ActionLog | null
}

const LIGHT = "light"
const emitterKey = (i: number) => `e${i}`
const emitterIndex = (key: string) => Number(key.slice(1))

/** `base`, or `base 2`, `base 3` ... when a part already has it (the native
 *  add's own rule, so an op can name the part it makes). */
function freeName(model: EffectView, base: string): string {
    const taken = new Set(model.emitters.map(e => e.name))
    if (!taken.has(base)) return base
    for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`
}

/** The key a one-row drag moved, and the key it now sits before (null: the
 *  end), from the order before and after; null when none moved alone. */
function movedKey(was: readonly string[], now: readonly string[]): { key: string; before: string | null } | null {
    for (const key of was) {
        const a = was.filter(k => k !== key), b = now.filter(k => k !== key)
        if (a.length === b.length && a.every((k, i) => k === b[i]) && was.indexOf(key) !== now.indexOf(key)) {
            const at = now.indexOf(key)
            return { key, before: at + 1 < now.length ? now[at + 1] : null }
        }
    }
    return null
}

export function EffectPartsPanel({ nodeId, model, part, setPart, getLog }: EffectPartsPanelProps) {
    const theme = useTheme()
    const sizing = useSizing()
    const { openContextMenu } = useContextMenu()
    const items = useMemo((): HierarchyItem[] => {
        if (!model) return []
        const rows: HierarchyItem[] = model.emitters.map((e, i) => ({
            key: emitterKey(i),
            name: e.name,
            folder: "",
            count: e.rate > 0 ? `${Math.round(e.rate)}/s` : e.bursts.length > 0 ? `x${e.bursts.reduce((n, b) => n + b[1], 0)}` : "",
            detail: e.shape.kind === "point" ? "Point" : e.shape.kind === "sphere" ? "Sphere" : "Cone",
        }))
        rows.push({ key: LIGHT, name: "Light", folder: "", count: "", detail: model.light.strength > 0 ? "Light" : "Off" })
        return rows
    }, [model])
    const modelRef = useRef(model)
    modelRef.current = model
    const itemsRef = useRef(items)
    itemsRef.current = items
    const shown = useCallback((key: string) => {
        const m = modelRef.current
        if (!m) return true
        return key === LIGHT ? m.light.shown !== false : m.emitters[emitterIndex(key)]?.shown !== false
    }, [])
    const lit = useCallback((key: string): HierarchyLit => {
        if (part === null) return "none"
        return (part.kind === "light" ? key === LIGHT : key === emitterKey(part.index)) ? "all" : "none"
    }, [part])

    const step = useCallback((ops: EffectOp | EffectOp[], label: string) => effectOpStep(getLog(), nodeId, ops, label) !== null, [getLog, nodeId])

    // Turning parts off and on: one step for a click, a drag down the eyes
    // or a solo.
    const applyEye = useCallback((set: Array<{ key: string; shown: boolean }>) => {
        const m = modelRef.current
        if (!m || set.length === 0) return false
        const ops: EffectOp[] = set.map(s => s.key === LIGHT
            ? { op: "set", field: "light.shown", value: s.shown }
            : { op: "set", part: emitterIndex(s.key), field: "shown", value: s.shown })
        const name = (key: string) => (key === LIGHT ? "Light" : m.emitters[emitterIndex(key)]?.name ?? "part")
        const label = set.length === 1 ? `${set[0].shown ? "Show" : "Hide"} ${name(set[0].key)}` : "Show and hide parts"
        return step(ops, label)
    }, [step])

    // A rename the panel opens: on request, and for a new part once its row is in.
    const [renaming, setRenaming] = useState<{ key: string; seq: number } | null>(null)
    const rename = useCallback((rowKey: string) => setRenaming(r => ({ key: rowKey, seq: (r?.seq ?? 0) + 1 })), [])
    const [renameNew, setRenameNew] = useState<string | null>(null)
    useEffect(() => {
        if (renameNew === null || !buildRows(items, new Set()).some(r => hierarchyRowKey(r) === renameNew)) return
        rename(renameNew)
        setRenameNew(null)
    }, [items, renameNew, rename])

    const addPart = useCallback(() => {
        const m = modelRef.current
        if (!m) return
        const name = freeName(m, "Part")
        if (!step({ op: "add", name }, "New part")) return
        const index = m.emitters.length
        setPart({ kind: "emitter", index })
        setRenameNew(`p:${emitterKey(index)}`)
    }, [step, setPart])

    const menuFor = useCallback((row: HierarchyRow): MenuItemOrSeparator[] => {
        const m = modelRef.current
        if (!m || row.kind !== "item") return []
        const key = row.item.key
        const solo = { label: `Show Only ${row.item.name}`, onSelect: () => { applyEye(soloSet(itemsRef.current, shown, [key])) } }
        if (key === LIGHT) return [solo]
        const i = emitterIndex(key)
        const e = m.emitters[i]
        return [
            { label: "Rename", onSelect: () => rename(hierarchyRowKey(row)) },
            {
                // The copy goes just below its original.
                label: "Duplicate", disabled: m.emitters.length >= 16, onSelect: () => {
                    const name = freeName(m, e.name)
                    const next = m.emitters[i + 1]
                    if (step([{ op: "add", from: i, name }, { op: "order", part: name, before: next ? next.name : null }], `Duplicate ${e.name}`)) setPart({ kind: "emitter", index: i + 1 })
                },
            },
            solo,
            { separator: true },
            {
                label: "Delete Part", onSelect: () => {
                    if (!step({ op: "remove", part: i }, `Delete ${e.name}`)) return
                    const left = m.emitters.length - 1
                    setPart(left > 0 ? { kind: "emitter", index: Math.min(i, left - 1) } : { kind: "light" })
                },
            },
        ]
    }, [applyEye, shown, rename, step, setPart])

    const onAction = useCallback((a: HierarchyAction): boolean | void => {
        const m = modelRef.current
        if (!m) return false
        if (a.type === "eye") return applyEye(a.set)
        if (a.type === "move") {
            const moved = movedKey(itemsRef.current.map(it => it.key), a.move.order)
            // The light is not a part in the order: it stays last.
            if (!moved || moved.key === LIGHT) return false
            const i = emitterIndex(moved.key)
            const before = moved.before === null || moved.before === LIGHT ? null : emitterIndex(moved.before)
            if (!step({ op: "order", part: i, before }, `Move ${m.emitters[i].name}`)) return false
            const to = before === null ? m.emitters.length - 1 : before > i ? before - 1 : before
            if (part?.kind === "emitter" && part.index === i) setPart({ kind: "emitter", index: to })
            return true
        }
        const row = a.row
        if (a.type === "select") {
            const key = a.keys[0]
            if (!key) return false
            setPart(key === LIGHT ? { kind: "light" } : { kind: "emitter", index: emitterIndex(key) })
            return true
        }
        if (a.type === "menu") {
            const menu = menuFor(row)
            if (menu.length === 0) return false
            openContextMenu(menu, { x: a.x, y: a.y })
            return true
        }
        if (a.type === "rename") {
            if (row.kind !== "item" || row.item.key === LIGHT) return false
            const i = emitterIndex(row.item.key)
            const name = a.name.trim()
            if (name === "" || name === m.emitters[i].name) return false
            return step({ op: "set", part: i, field: "name", value: name }, "Rename part")
        }
        return false
    }, [applyEye, step, menuFor, openContextMenu, part, setPart])

    // The first button's glyph, not its hover box, on the edge.
    const EDGE = theme.spacing.md
    const footer = (
        <View testID="effect-parts-buttons" style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.xs, paddingVertical: theme.spacing.sm,
                                                     paddingHorizontal: EDGE - (sizing.controlHeight - sizing.iconSizeSm) / 2 }}>
            <HierarchyBarButton testID="effect-parts-new-part" icon="ui-circle-plus" tooltip="effect.parts.newPart"
                                disabled={(model?.emitters.length ?? 16) >= 16} onPress={addPart} />
        </View>
    )
    return (
        <HierarchyPanel
            title="Parts"
            items={items}
            shown={shown}
            lit={lit}
            onAction={onAction}
            testID="effect-editor-parts"
            rowTestID="effect-parts"
            itemWord="part"
            renameRequest={renaming}
            emptyText="No parts yet."
            noMatchText="No part matches."
            searchPlaceholder="Search parts"
            footer={footer}
        />
    )
}
