// The Hierarchy panel over a mesh's parts (a body in about 51 parts): the
// mesh adapter over editor3d's HierarchyPanel. Each part is an item (its
// number the key, its group the folder, its triangles the count, its
// variant the detail). The panel's eyes become one parts op, a row click
// selects its parts' faces (Face Mode), Shift adds or takes away, and a
// face picked in the view lights its row; hover tints the part in the view.
// Double-click or F2 renames, the grip moves a part or a folder (into the
// folder it lands in), and the menu moves the selection into a part, makes
// one from it, merges or deletes. The eye button's menu: Reset shows each
// part as its default (the file's, or shown for a part made here), and Set
// as Default makes what shows now the default, which the .glb export
// writes. The one rule (mesh/MeshParts.h): an edit changes only shown,
// unlocked parts. With one submesh selected whole, the inspector below the
// rows shows its name, counts and frame to type into
// (MeshPartInspector.tsx); its row menu has Apply Transforms too.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View } from "../components"
import type { MenuItemOrSeparator } from "../components"
import { useSizing, useTheme } from "../theme"
import type { MeshOp, MeshPartInfo, MeshSlotInfo } from "../magerie"
import { onMeshChange, MESH_MAX_SLOTS } from "../mesh"
import { HierarchyPanel, HierarchyBarButton, buildRows, hierarchyRowKey, isUnder, itemsOfRow, parentFolder, refolder, soloSet } from "../editor3d"
import type { HierarchyAction, HierarchyItem, HierarchyLit, HierarchyRow } from "../editor3d"
import { useMeshKey } from "./meshKeys"
import { MeshPartInspector, applyTransformsMenu } from "./MeshPartInspector"

/** What the panel asks of the editor. */
export interface MeshPartsActions {
    /** A parts or part op as one undo step; false (its reason shown) when refused. */
    apply: (op: MeshOp) => boolean
    /** An op shown while a drag goes on, in place of the last one shown:
     *  each runs from where the drag began, and none is an undo step until
     *  `apply` lands the last value (or `endLive` drops it). */
    applyLive: (op: MeshOp) => boolean
    endLive: () => void
    /** The parts' faces selected in the view (Face Mode first). */
    selectParts: (parts: number[], how: "set" | "add" | "remove") => void
    /** The part under the pointer lit in the view; -1 none. */
    hoverPart: (part: number) => void
    notice: (text: string) => void
    openMenu: (items: MenuItemOrSeparator[], at: { x: number; y: number }) => void
}

export interface MeshPartsPanelProps {
    nodeId: string
    meshId: string
    /** Bumped when the view's selection changes: the rows light from it. */
    selectionTick: number
    actions: MeshPartsActions
}

function partLabel(p: MeshPartInfo): string {
    return p.name || `Submesh ${p.part}`
}

/** "812", "12.4k": a part's triangles, short. */
function triangles(n: number): string {
    return n < 1000 ? String(n) : n < 100000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`
}

/** The 3D view's Material submenu for the selection (3d-material-slots.md
 *  section 6): the slots with their swatches, ticking the one every touched
 *  part draws with, then New Slot. A slot is a part's, so a choice moves
 *  every unlocked part the selected faces touch: one step. Null with no
 *  face selected. */
export function selectionMaterialMenu(meshId: string, apply: (op: MeshOp) => boolean): MenuItemOrSeparator | null {
    const info = magerie.mesh!.info(meshId)
    const touched = (info?.parts ?? []).filter(p => p.selected > 0 && !p.locked)
    if (!info || touched.length === 0) return null
    const set = (slot: number) => apply({ op: "parts", set: touched.map(p => ({ part: p.part, slot })) })
    return {
        label: "Material",
        submenu: [
            ...info.slots.map(s => ({ label: s.name, swatch: s.swatch, checked: touched.every(p => p.slot === s.slot), onSelect: () => { set(s.slot) } })),
            {
                label: "New Slot", disabled: info.slots.length >= MESH_MAX_SLOTS,
                onSelect: () => { if (apply({ op: "slots", set: [{ slot: info.slots.length }] })) set(info.slots.length) },
            },
        ],
    }
}

export function MeshPartsPanel({ nodeId, meshId, selectionTick, actions }: MeshPartsPanelProps) {
    const theme = useTheme()
    const sizing = useSizing()
    const [changes, setChanges] = useState(0)
    useEffect(() => onMeshChange(id => {
        if (id === nodeId || id === "*") setChanges(c => c + 1)
    }), [nodeId])
    const info = useMemo(() => magerie.mesh!.info(meshId), [meshId, changes, selectionTick])
    const parts = useMemo(() => info?.parts ?? [], [info])
    const slots = useMemo(() => info?.slots ?? [], [info])
    // Each part row's slot mark, once the mesh has more than the one slot.
    const items = useMemo<HierarchyItem[]>(() => parts.map(p => ({
        key: String(p.part), name: partLabel(p), folder: p.group, count: triangles(p.triangles),
        // With slots to tell apart, the slot (its swatch and name) takes the
        // variant's column, the variant its tooltip (the slot is what is looked
        // at and changed; the variant is the file's).
        ...(slots.length > 1 ? {
            mark: String(p.slot + 1), markName: slots[p.slot]?.name, markColor: slots[p.slot]?.swatch,
            markTooltip: p.variant ? `${slots[p.slot]?.name}. Variant ${p.variant}` : slots[p.slot]?.name,
        } : { detail: p.variant }),
    })), [parts, slots])
    const slotsRef = useRef(slots)
    slotsRef.current = slots
    const byKey = useMemo(() => new Map(parts.map(p => [String(p.part), p])), [parts])
    // The row (hierarchyRowKey) whose name is being edited; seq bumps to open it again.
    const [renaming, setRenaming] = useState<{ key: string; seq: number } | null>(null)
    const rename = (key: string) => setRenaming(r => ({ key, seq: (r?.seq ?? 0) + 1 }))
    // The row last clicked to select, for F2.
    const clicked = useRef<string | null>(null)
    const partsRef = useRef(parts)
    partsRef.current = parts
    const itemsRef = useRef(items)
    itemsRef.current = items
    const actionsRef = useRef(actions)
    actionsRef.current = actions
    // The view's tint goes with the panel.
    useEffect(() => () => actionsRef.current.hoverPart(-1), [])
    const shown = useCallback((key: string) => byKey.get(key)?.visible ?? true, [byKey])
    const locked = useCallback((key: string) => byKey.get(key)?.locked ?? false, [byKey])
    const lit = useCallback((key: string): HierarchyLit => {
        const p = byKey.get(key)
        return !p || p.selected === 0 ? "none" : p.selected === p.faces ? "all" : "some"
    }, [byKey])
    const partsOf = (row: HierarchyRow) => itemsOfRow(row).map(i => byKey.get(i.key)).filter((p): p is MeshPartInfo => p !== undefined)

    const applyEye = (set: Array<{ key: string; shown: boolean }>) => {
        if (set.length > 0) actionsRef.current.apply({ op: "parts", set: set.map(s => ({ part: Number(s.key), visible: s.shown })) })
    }
    const setVisible = (list: MeshPartInfo[], visible: boolean) =>
        applyEye(list.filter(p => p.visible !== visible).map(p => ({ key: String(p.part), shown: visible })))
    const toggleLock = (members: MeshPartInfo[]) => {
        const all = members.every(p => p.locked)
        actionsRef.current.apply({ op: "parts", set: members.map(p => ({ part: p.part, locked: !all })) })
    }

    // The members onto a slot: one step.
    const setSlot = (members: MeshPartInfo[], slot: number) =>
        actionsRef.current.apply({ op: "parts", set: members.map(p => ({ part: p.part, slot })) })
    // A new slot at the end, named "Material n" by the engine; then the members onto it.
    const newSlot = (members: MeshPartInfo[]) => {
        const slot = slotsRef.current.length
        if (actionsRef.current.apply({ op: "slots", set: [{ slot }] }) && members.length > 0) setSlot(members, slot)
    }
    const full = () => slotsRef.current.length >= MESH_MAX_SLOTS
    // Material: the slots, the members' own ticked, then New Slot.
    const materialMenu = (members: MeshPartInfo[]): MenuItemOrSeparator => ({
        label: "Material",
        disabled: members.every(p => p.locked),
        submenu: [
            ...slotsRef.current.map(s => ({ label: s.name, swatch: s.swatch, checked: members.every(p => p.slot === s.slot), onSelect: () => setSlot(members.filter(p => !p.locked), s.slot) })),
            { label: "New Slot", disabled: full(), onSelect: () => newSlot(members.filter(p => !p.locked)) },
        ],
    })

    const menuFor = (row: HierarchyRow): MenuItemOrSeparator[] => {
        const all = partsRef.current
        const members = partsOf(row)
        const name = row.kind === "folder" ? row.name : row.item.name
        const isLocked = members.every(p => p.locked)
        const items: MenuItemOrSeparator[] = [
            { label: `Show Only ${name}`, onSelect: () => applyEye(soloSet(itemsRef.current, shown, itemsOfRow(row).map(i => i.key))) },
            { label: isLocked ? "Unlock" : "Lock", onSelect: () => toggleLock(members) },
            materialMenu(members),
        ]
        if (row.kind === "folder") {
            const group = row.folder
            items.unshift({ label: "Rename Folder", onSelect: () => rename(`g:${group}`) })
            // Its parts and folders move up one, into the folder it was in.
            items.push({ separator: true }, {
                label: "Delete Folder", onSelect: () => actionsRef.current.apply({
                    op: "parts", set: all.filter(p => isUnder(p.group, group)).map(p => ({ part: p.part, group: refolder(p.group, group, parentFolder(group)) })),
                }),
            })
            return items
        }
        const part = members[0]
        const others = all.filter(p => p.part !== part.part && p.selected > 0)
        const faces = (magerie.mesh!.info(meshId)?.selected.faces ?? [])
        items.unshift({ label: "Rename", onSelect: () => rename(`p:${part.part}`) })
        items.push(
            { separator: true },
            { label: "Move Selected Faces Here", disabled: faces.length === 0 || part.locked,
              onSelect: () => actionsRef.current.apply({ op: "part", part: part.part, faces }) },
            { label: "New Submesh from Selection", disabled: faces.length === 0, onSelect: () => newPart(faces) },
            { label: others.length > 0 ? `Merge ${others.length === 1 ? partLabel(others[0]) : `${others.length} Selected Submeshes`} Here` : "Merge Selected Submeshes Here",
              disabled: others.length === 0 || part.locked,
              onSelect: () => actionsRef.current.apply({ op: "parts", merge: { into: part.part, parts: others.map(p => p.part) } }) },
            { separator: true },
            { label: "Apply Transforms", disabled: part.locked || !part.visible || part.faces === 0, submenu: applyTransformsMenu(part.part, op => actionsRef.current.apply(op)) },
            { separator: true },
            { label: "Delete Submesh", disabled: part.locked, onSelect: () => actionsRef.current.apply({ op: "parts", remove: [part.part] }) },
        )
        return items
    }
    // A new row's rename opens once the row is in (a row mounted with its
    // trigger set would not see it change).
    const [renameNew, setRenameNew] = useState<string | null>(null)
    useEffect(() => {
        if (renameNew === null || !buildRows(items, new Set()).some(r => hierarchyRowKey(r) === renameNew)) return
        rename(renameNew)
        setRenameNew(null)
    }, [items, renameNew])
    const newPart = (faces: number[]) => {
        const before = new Set(partsRef.current.map(p => p.part))
        if (actionsRef.current.apply({ op: "part", part: "new", faces })) {
            const made = magerie.mesh!.info(meshId)?.parts?.find(p => !before.has(p.part))
            if (made) setRenameNew(`p:${made.part}`)
        }
    }
    // The lowest part number not in use, from 1.
    const freePart = () => {
        const used = new Set(partsRef.current.map(p => p.part))
        let n = 1
        while (used.has(n)) n++
        return n
    }
    // + New Part: the selected faces, else an empty part to model into.
    const addPart = () => {
        const faces = magerie.mesh!.info(meshId)?.selected.faces ?? []
        if (faces.length > 0) return newPart(faces)
        const n = freePart()
        if (actionsRef.current.apply({ op: "parts", set: [{ part: n, name: `Submesh ${n}` }] })) setRenameNew(`p:${n}`)
    }
    // New Folder: the parts with selected faces into a new folder, in the
    // folder they share, else a new empty part in it at the top (a folder
    // is its parts' shared path). Its rename opens it.
    const addGroup = () => {
        const chosen = partsRef.current.filter(p => p.selected > 0 && !p.locked)
        let base = chosen.length > 0 ? chosen[0].group : ""
        while (base !== "" && !chosen.every(p => isUnder(p.group, base))) base = parentFolder(base)
        const at = (name: string) => base === "" ? name : `${base}/${name}`
        let g = 1
        while (partsRef.current.some(p => isUnder(p.group, at(`Folder ${g}`)))) g++
        const group = at(`Folder ${g}`)
        const set = chosen.length > 0 ? chosen.map(p => ({ part: p.part, group })) : [{ part: freePart(), name: `Submesh ${freePart()}`, group }]
        if (actionsRef.current.apply({ op: "parts", set })) setRenameNew(`g:${group}`)
    }

    const onAction = (action: HierarchyAction): boolean | void => {
        const a = actionsRef.current
        if (action.type === "eye") return applyEye(action.set)
        if (action.type === "move") {
            const { order, set } = action.move
            return a.apply({ op: "parts", order: order.map(Number), ...(set.length > 0 ? { set: set.map(s => ({ part: Number(s.key), group: s.folder })) } : {}) })
        }
        const row = action.row
        if (action.type === "hover") return a.hoverPart(action.on && row.kind === "item" ? Number(row.item.key) : -1)
        if (action.type === "menu") return a.openMenu(menuFor(row), { x: action.x, y: action.y })
        if (action.type === "lock") return toggleLock(partsOf(row))
        if (action.type === "select") {
            const members = partsOf(row)
            const open = members.filter(p => p.visible && !p.locked)
            if (open.length === 0) {
                const p = members[0]
                const what = row.kind === "item" ? partLabel(p) : `Everything in ${row.name}`
                const isLocked = row.kind === "item" ? p.locked : members.every(q => q.locked)
                a.notice(`${what} is ${isLocked ? "locked" : "hidden"}: ${isLocked ? "unlock" : "show"} it to select it`)
                return
            }
            const all = open.every(p => p.selected === p.faces)
            clicked.current = hierarchyRowKey(row)
            return a.selectParts(open.map(p => p.part), action.shift ? (all ? "remove" : "add") : "set")
        }
        if (action.type === "rename" && row.kind === "item") {
            const part = byKey.get(row.item.key)
            if (part && action.name !== part.name) return a.apply({ op: "parts", set: [{ part: part.part, name: action.name }] })
            return
        }
        if (action.type === "rename" && row.kind === "folder") {
            setRenaming(null)
            const parent = parentFolder(row.folder)
            const to = parent === "" ? action.name : `${parent}/${action.name}`
            return to !== row.folder &&
                a.apply({ op: "parts", set: partsRef.current.filter(p => isUnder(p.group, row.folder)).map(p => ({ part: p.part, group: refolder(p.group, row.folder, to) })) })
        }
    }

    // F2 renames the row the selection is: the row clicked, while the
    // selection is still its parts; else the smallest folder, or the part,
    // whose shown, unlocked parts are all selected and nothing else.
    useMeshKey("mesh.parts.rename", () => {
        const all = partsRef.current
        const picked = all.filter(p => p.selected > 0)
        if (picked.length === 0) return
        const isSelection = (r: HierarchyRow) => {
            const members = partsOf(r)
            const ids = new Set(members.map(p => p.part))
            return picked.every(p => ids.has(p.part)) && members.every(p => !p.visible || p.locked || p.selected === p.faces)
        }
        const rows = buildRows(itemsRef.current, new Set())
        const last = rows.find(r => hierarchyRowKey(r) === clicked.current)
        const row = last && isSelection(last) ? last : [...rows].reverse().find(isSelection)
        if (row) rename(hierarchyRowKey(row))
    })

    // The first button's glyph, not its hover box, on the edge.
    const EDGE = theme.spacing.md
    const differs = parts.some(p => p.visible !== p.shownByDefault)
    const footer = (
        <View testID="mesh-editor-parts-buttons" style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.xs, paddingVertical: theme.spacing.sm,
                                                           paddingHorizontal: EDGE - (sizing.controlHeight - sizing.iconSizeSm) / 2 }}>
            <HierarchyBarButton testID="mesh-editor-parts-menu" icon="ui-eye" tooltip="mesh.parts.menu" disabled={parts.length === 0}
                       onPress={at => actions.openMenu([
                           { label: "Show All", disabled: parts.every(p => p.visible), onSelect: () => setVisible(partsRef.current, true) },
                           { label: "Hide All", disabled: parts.every(p => !p.visible), onSelect: () => setVisible(partsRef.current, false) },
                           { separator: true },
                           { label: "Reset to Default", disabled: !differs, onSelect: () => { actions.apply({ op: "parts", reset: true }) } },
                           { label: "Set as Default", disabled: !differs, onSelect: () => { actions.apply({ op: "parts", setDefault: true }) } },
                       ], at)} />
            <HierarchyBarButton testID="mesh-editor-parts-new-part" icon="ui-circle-plus" tooltip="mesh.parts.newPart" onPress={addPart} />
            <HierarchyBarButton testID="mesh-editor-parts-new-folder" icon="ui-folder-plus" tooltip="mesh.parts.newFolder" onPress={addGroup} />
            <HierarchyBarButton testID="mesh-editor-parts-materials" icon="ui-palette" tooltip="mesh.parts.materials"
                       onPress={at => actions.openMenu(slotsMenu(slots, partsRef.current, actions, () => newSlot([])), at)} />
        </View>
    )
    // The inspector: one submesh selected, all of it, and nothing else.
    const picked = parts.filter(p => p.selected > 0)
    const one = picked.length === 1 && picked[0].selected === picked[0].faces ? picked[0] : null
    const detail = one && (
        <MeshPartInspector part={one} apply={op => actionsRef.current.apply(op)} applyLive={op => actionsRef.current.applyLive(op)}
                           endLive={() => actionsRef.current.endLive()} />
    )
    return (
        <HierarchyPanel title="Hierarchy" items={items} shown={shown} lit={lit} locked={locked} onAction={onAction}
                        testID="mesh-editor-parts" rowTestID="mesh-editor" itemWord="part" foldMemory={meshId}
                        renameRequest={renaming} emptyText="One submesh. Select faces and click New Submesh to make another."
                        noMatchText="No submesh matches." searchPlaceholder="Search submeshes" detail={detail} footer={footer} />
    )
}

const MODES: Array<{ mode: MeshSlotInfo["mode"]; label: string }> = [
    { mode: "opaque", label: "Opaque" }, { mode: "alphaTest", label: "Alpha Test" },
    { mode: "alphaBlend", label: "Alpha Blend" }, { mode: "additive", label: "Additive" },
]

/** The Materials button's menu (3d-material-slots.md section 6): a submenu
 *  per slot (Select Faces, its mode, Two-Sided, Unlit, Delete), then New
 *  Slot. Each choice is one step. */
function slotsMenu(slots: MeshSlotInfo[], parts: MeshPartInfo[], actions: MeshPartsActions, newSlot: () => void): MenuItemOrSeparator[] {
    const apply = actions.apply
    const set = (slot: number, change: Partial<Omit<MeshSlotInfo, "slot">>) => { apply({ op: "slots", set: [{ slot, ...change }] }) }
    return [
        ...slots.map(s => ({
            label: `${s.slot + 1}  ${s.name}`,
            swatch: s.swatch,
            submenu: [
                // Its parts' faces, the ones that can be: a selection step.
                (() => {
                    const on = parts.filter(p => p.slot === s.slot && p.visible && !p.locked).map(p => p.part)
                    return { label: "Select Faces", disabled: on.length === 0, onSelect: () => actions.selectParts(on, "set") }
                })(),
                ...MODES.map(m => ({ label: m.label, checked: s.mode === m.mode, onSelect: () => set(s.slot, { mode: m.mode }) })),
                { label: "Two-Sided", checked: s.twoSided, onSelect: () => set(s.slot, { twoSided: !s.twoSided }) },
                { label: "Unlit", checked: s.unlit, onSelect: () => set(s.slot, { unlit: !s.unlit }) },
                // Slot 0 stays; a deleted slot's parts go to it.
                { label: "Delete", disabled: s.slot === 0, onSelect: () => { apply({ op: "slots", remove: [s.slot] }) } },
            ],
        })),
        { separator: true },
        { label: "New Slot", disabled: slots.length >= MESH_MAX_SLOTS, onSelect: newSlot },
    ]
}
