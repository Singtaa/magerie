// The Figma-style hierarchy panel for a Frame. Every mutation goes through
// the frame's reducer-tested nesting actions; this is view and interaction.

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, Pressable, Icon, BodyText, NodeListRowLabel, NODE_LIST_DOUBLE_CLICK_MS, NODE_LIST_ROW_GAP, isPrimaryPress, isContextClick } from "../../components"
import { useColors } from "../../theme"
import { Tooltip } from "../../tooltip"
import { generateGuid } from "../../graph-model"
import { paintToSolid } from "../../graph-model"
import type { VectorPath, VectorGroup, VectorMask, VectorMaskMode, FrameImageElement, TextObject } from "../../graph-model"
import type { PointerEvent } from "../../styles"
import { localPointer, pressTime, isDoublePress } from "../../utils"
import type { PressTime } from "../../utils"
import { buildFrameTree, flattenVisibleRows, computeDropTarget, type FrameTreeRow } from "./vectorFrameTree"
import { frameElementSelectionIds } from "./frameElementSelection"
import { groupSelection } from "./vectorFrameOps"
import type { VectorMemberAction } from "../types"
import { runAsOneStep } from "../../actions"
import { frameMemberLabels } from "./frameMemberLabels"

/** Rows visible before the list scrolls. */
const MAX_VISIBLE_ROWS = 12
const ROW_H = 26
const INDENT = 14
/** A row's leading glyph (caret, swatch, image, text, mask), 12 wide in a
 *  16 slot: its edge sits NODE_LIST_ROW_GAP from the name, as an Image
 *  layer's thumbnail does. */
const LEAD_SLOT = { width: 16, height: 20, alignItems: "center", justifyContent: "center", marginRight: NODE_LIST_ROW_GAP - (16 - 12) / 2 } as const

export interface VectorFrameTreeProps {
    nodeId: string
    members: VectorPath[]
    groups: VectorGroup[]
    /** Nest, reorder and remove like paths (same parentId / order). */
    images?: FrameImageElement[]
    texts?: TextObject[]
    /** Absent: edits do nothing, mask rows read-only. */
    onVectorMemberAction?: (action: VectorMemberAction) => void
    onSelectMask?: (groupId: string, maskId: string) => void
    onSelectMember: (pathId: string, additive?: boolean) => void
    onDeleteMember: (pathId: string) => void
    onSelectImage?: (elementId: string, additive?: boolean) => void
    onDeleteImage?: (elementId: string) => void
    /** The board's whole element selection (`frameElementSelectionKey`): the list
     *  mirrors it, so a board multi-select reaches Group (#988). */
    selectedElementKey?: string
    onSelectText?: (textId: string, additive?: boolean) => void
    onDeleteText?: (textId: string) => void
    /** Every member row's eye and lock (#1009). In an animated Frame the eye
     *  toggles visibility in the SELECTED state (hidden in one, shown in the
     *  next is a build-in). Absent: member rows have neither. */
    memberVisibility?: {
        /** 1-based, for the tooltip; empty in a still Frame. */
        stateLabel: string
        isVisible: (elementId: string) => boolean
        onToggle: (elementId: string) => void
        isLocked: (elementId: string) => boolean
        onToggleLock: (elementId: string) => void
    }
    /** The list's own selection, members and groups (a selected group's
     *  fields render below the list). */
    onSelectionChange?: (ids: ReadonlySet<string>) => void
    /** A group row selects the group on the board too (its box shows). */
    onSelectGroup?: (groupId: string, additive?: boolean) => void
}

type RowKind = "path" | "image" | "text" | "group"

function swatchColor(p: VectorPath): string {
    // A gradient's first stop, as every flat consumer shows it.
    const fill = paintToSolid(p.style.fill)
    if (fill && fill !== "none") return fill
    const stroke = paintToSolid(p.style.stroke)
    if (stroke && stroke !== "none") return stroke
    return "#888888"
}

/** The mode IS a mask's identity, more than its index. */
const MASK_MODE_LABEL: Record<VectorMaskMode, string> = {
    add: "Add", subtract: "Subtract", intersect: "Intersect",
    lighten: "Lighten", darken: "Darken", difference: "Difference",
}
function maskLabel(mask: VectorMask): string {
    const mode = MASK_MODE_LABEL[mask.mode] ?? mask.mode
    return mask.inverted ? `${mode} mask (inverted)` : `${mode} mask`
}

export const VectorFrameTree = memo(function VectorFrameTree({
    nodeId, members, groups, images = [], texts = [],
    onVectorMemberAction, onSelectMember, onDeleteMember,
    onSelectImage, onDeleteImage, onSelectText, onDeleteText, memberVisibility, selectedElementKey, onSelectionChange, onSelectGroup,
    onSelectMask,
}: VectorFrameTreeProps) {
    const colors = useColors()
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
    const [selected, setSelected] = useState<Set<string>>(new Set())
    const onSelectionChangeRef = useRef(onSelectionChange)
    onSelectionChangeRef.current = onSelectionChange
    useEffect(() => { onSelectionChangeRef.current?.(selected) }, [selected])
    // A list click on a member row goes to the board and comes back as the
    // key; group rows the list picked stay picked through that echo, while a
    // change made on the board replaces the list outright.
    const fromListRef = useRef(false)
    useEffect(() => {
        if (selectedElementKey === undefined) return
        const keepListOnly = fromListRef.current
        fromListRef.current = false
        setSelected(prev => {
            const next = new Set(frameElementSelectionIds(selectedElementKey))
            if (keepListOnly) for (const id of prev) if (groups.some(g => g.id === id)) next.add(id)
            if (next.size === prev.size && [...next].every(id => prev.has(id))) return prev
            return next
        })
    }, [selectedElementKey]) // eslint-disable-line react-hooks/exhaustive-deps -- groups read at sync time

    // Every edit replaces the group's whole list: a mask is not a member.
    const editMasks = useCallback((groupId: string, edit: (masks: VectorMask[]) => VectorMask[]) => {
        if (!onVectorMemberAction) return
        const current = groups?.find(g => g.id === groupId)?.masks ?? []
        onVectorMemberAction({ type: "setVectorMasks", groupId, masks: edit([...current]) })
    }, [onVectorMemberAction, groups])
    const toggleMaskInverted = useCallback((groupId: string, maskId: string) => {
        editMasks(groupId, list => list.map(m => m.id === maskId ? { ...m, inverted: !m.inverted } : m))
    }, [editMasks])
    const removeMask = useCallback((groupId: string, maskId: string) => {
        editMasks(groupId, list => list.filter(m => m.id !== maskId))
    }, [editMasks])
    const [drag, setDrag] = useState<{ id: string; kind: RowKind } | null>(null)
    const [hover, setHover] = useState<{ index: number; zone: "before" | "into" | "after" } | null>(null)
    const dragRef = useRef<{ id: string; kind: RowKind; startY: number; moved: boolean } | null>(null)
    // The list takes a row's presses (its drag), so it spots a double-click on
    // a name and opens that row's rename, as a layer's opens.
    const lastNameClickRef = useRef<{ id: string; at: PressTime } | null>(null)
    const [renaming, setRenaming] = useState<{ id: string; n: number }>({ id: "", n: 0 })
    // NATIVE scroll (as OmniMenu): rows are plain absolute children, no JS
    // windowing. Pointer math reads the TRUE offset from the element;
    // mirroring wheel deltas in JS drifted.

    const tree = useMemo(() => buildFrameTree(nodeId, members, groups, images, texts), [nodeId, members, groups, images, texts])
    const rows = useMemo(() => flattenVisibleRows(tree, collapsed), [tree, collapsed])
    const viewportHeight = Math.min(rows.length, MAX_VISIBLE_ROWS) * ROW_H
    const contentSize = useMemo(() => ({ width: 0, height: rows.length * ROW_H }), [rows.length])
    const pathLabels = useMemo(() => frameMemberLabels(members, images, texts), [members, images, texts])

    const listTestId = `vector-frame-tree-${nodeId}`
    // ROW_H is LAYOUT px on a zoomed board; containerY is screen px.
    const contentY = (e: PointerEvent) => {
        const el = magerie.findElementByTestId(listTestId) as {
            getScrollOffset?: () => { x: number; y: number }
            convertPointFromScreen?: (x: number, y: number) => { x: number; y: number }
        } | null
        return localPointer(e, el).y + (el?.getScrollOffset?.().y ?? 0)
    }
    const rowFromY = (y: number) => Math.max(0, Math.min(rows.length - 1, Math.floor(y / ROW_H)))
    const zoneFromY = (y: number, kind: RowKind) => {
        const f = (y - Math.floor(y / ROW_H) * ROW_H) / ROW_H
        if (kind === "group" && f >= 0.3 && f <= 0.7) return "into" as const
        return f < 0.5 ? "before" as const : "after" as const
    }

    // A row's pick, mirrored to the BOARD selection: a click's (on the up) and
    // a right press's (on the down).
    const pickRow = useCallback((id: string, kind: RowKind, additive: boolean) => {
        setSelected(prev => {
            if (additive) { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n }
            return new Set([id])
        })
        if (kind !== "group" || onSelectGroup) fromListRef.current = true
        if (kind === "path") onSelectMember(id, additive)
        else if (kind === "group") onSelectGroup?.(id, additive)
        else if (kind === "image") onSelectImage?.(id, additive)
        else if (kind === "text") onSelectText?.(id, additive)
    }, [onSelectMember, onSelectGroup, onSelectImage, onSelectText])

    const onListDown = useCallback((e: PointerEvent) => {
        if (rows.length === 0) return
        const y = contentY(e)
        const idx = rowFromY(y)
        const row = rows[idx]
        // Only the left button reorders. A right press picks its row when it
        // isn't picked yet; a middle press does nothing here.
        if (!isPrimaryPress(e)) {
            if (isContextClick(e) && !selected.has(row.id)) {
                if (row.kind === "mask") {
                    setSelected(new Set([row.id]))
                    onSelectMask?.(row.parentId, row.id)
                } else pickRow(row.id, row.kind, false)
            }
            e.stopPropagation()
            return
        }
        // A mask never drags (no place in the reparent tree), but selects here
        // on pointer-down, not through the drag's pointer-up.
        if (row.kind === "mask") {
            setSelected(new Set([row.id]))
            onSelectMask?.(row.parentId, row.id)
            magerie.findElementByTestId(listTestId)?.setPointerCapture?.()
            e.stopPropagation()
            return
        }
        dragRef.current = { id: row.id, kind: row.kind, startY: y, moved: false }
        magerie.findElementByTestId(listTestId)?.setPointerCapture?.()
        e.stopPropagation()
    }, [rows, listTestId, onSelectMask, selected, pickRow])

    const onListMove = useCallback((e: PointerEvent) => {
        const d = dragRef.current
        if (!d) return
        const y = contentY(e)
        if (!d.moved && Math.abs(y - d.startY) < 4) return
        if (!d.moved) { d.moved = true; setDrag({ id: d.id, kind: d.kind }) }
        const idx = rowFromY(y)
        const row = rows[idx]
        if (row.kind === "mask") { setHover(null); e.stopPropagation(); return }
        setHover({ index: idx, zone: zoneFromY(y, row.kind) })
        e.stopPropagation()
    }, [rows])

    const commitDrop = useCallback((d: { id: string; kind: RowKind }, h: { index: number; zone: "before" | "into" | "after" }) => {
        const target = computeDropTarget(tree, rows, h.index, h.zone, d.id)
        if (!target) return
        onVectorMemberAction?.({
            type: "reparentVectorItem", kind: d.kind, id: d.id, parentId: target.parentId ?? null, frameId: nodeId, order: target.order,
        })
    }, [tree, rows, onVectorMemberAction, nodeId])

    const onListUp = useCallback((e: PointerEvent) => {
        const d = dragRef.current
        dragRef.current = null
        magerie.findElementByTestId(listTestId)?.releasePointerCapture?.()
        if (!d) return
        if (d.moved && hover) {
            commitDrop({ id: d.id, kind: d.kind }, hover)
        } else {
            // Shift or Cmd/Ctrl toggles, mirrored to the BOARD selection.
            const additive = !!(e.shiftKey || e.metaKey || e.ctrlKey)
            const name = magerie.findElementByTestId(`vfrow-label-${d.id}`)?.getScreenRect()
            const onName = !!name && e.x >= name.x && e.x <= name.x + name.width && e.y >= name.y && e.y <= name.y + name.height
            const last = lastNameClickRef.current
            const at = pressTime(e)
            if (onName && !additive && last?.id === d.id && isDoublePress(last.at, at, NODE_LIST_DOUBLE_CLICK_MS)) {
                lastNameClickRef.current = null
                setRenaming(r => ({ id: d.id, n: r.n + 1 }))
            } else lastNameClickRef.current = onName && !additive ? { id: d.id, at } : null
            pickRow(d.id, d.kind, additive)
        }
        setDrag(null)
        setHover(null)
        e.stopPropagation()
    }, [hover, commitDrop, listTestId, pickRow])

    // Cmd+G's: every kind, in the front-most item's place (groupSelection).
    const handleGroup = useCallback(() => {
        const made = groupSelection({ paths: members, groups, images, texts }, selected, { id: generateGuid(), name: "Group" })
        if (!made || made === "frames") return
        onVectorMemberAction?.({ type: "createVectorGroup", ...made })
        setSelected(new Set())
    }, [selected, members, groups, images, texts, onVectorMemberAction])

    const selectedGroupIds = useMemo(() => groups.filter(g => selected.has(g.id)).map(g => g.id), [groups, selected])
    const handleUngroup = useCallback(() => {
        if (selectedGroupIds.length === 0) return
        // One press, one undo step, however many groups.
        runAsOneStep(() => { for (const groupId of selectedGroupIds) onVectorMemberAction?.({ type: "ungroupVectorGroup", groupId }) })
        setSelected(new Set())
    }, [selectedGroupIds, onVectorMemberAction])

    const toggleCollapse = useCallback((id: string) => {
        setCollapsed(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
    }, [])

    return (
        <View style={{ gap: 4 }}>
            {/* Toolbar */}
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 2 }}>
                <Text style={{ color: colors.textSecondary, fontSize: 11, fontWeight: "medium" }}>Contents</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    <Tooltip id="frameContents.ungroup" testID={`vector-frame-ungroup-tip-${nodeId}`}>
                        <Pressable
                            testID={`vector-frame-ungroup-btn-${nodeId}`}
                            onPress={handleUngroup}
                            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                            style={{
                                height: 20, paddingHorizontal: 6, borderRadius: 4, justifyContent: "center",
                                backgroundColor: selectedGroupIds.length > 0 ? colors.surfaceHover : "transparent",
                            }}
                        >
                            <Text style={{ color: selectedGroupIds.length > 0 ? colors.text : colors.textSecondary, fontSize: 11 }}>Ungroup</Text>
                        </Pressable>
                    </Tooltip>
                    <Pressable
                        testID={`vector-frame-group-btn-${nodeId}`}
                        onPress={handleGroup}
                        onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                        style={{
                            flexDirection: "row", alignItems: "center", gap: 3, height: 20, paddingHorizontal: 6, borderRadius: 4,
                            backgroundColor: selected.size > 0 ? colors.surfaceHover : "transparent",
                        }}
                    >
                        <Icon name="ui-layers" size={11} color={selected.size > 0 ? colors.text : colors.textSecondary} />
                        <Text style={{ color: selected.size > 0 ? colors.text : colors.textSecondary, fontSize: 11 }}>Group</Text>
                    </Pressable>
                </View>
            </View>

            {rows.length === 0 ? (
                <BodyText style={{ color: colors.textSecondary, fontSize: 11, paddingHorizontal: 2, paddingVertical: 4 }}>
                    No vectors yet. Draw over this frame to add.
                </BodyText>
            ) : (
                <View
                    testID={listTestId}
                    style={{ height: viewportHeight, overflow: "hidden" }}
                    scrollEnabled={rows.length > MAX_VISIBLE_ROWS}
                    contentSize={contentSize}
                    onPointerDown={onListDown}
                    onPointerMove={onListMove}
                    onPointerUp={onListUp}
                >
                    {rows.map((row, i) => (
                        <Row
                            key={row.id}
                            row={row}
                            top={i * ROW_H}
                            label={row.kind === "mask" ? maskLabel(row.mask)
                                : row.kind === "group" ? ((row.node.kind === "group" && row.node.group.name) || "Group")
                                : (pathLabels.get(row.id) ?? "Path")}
                            swatch={row.kind !== "mask" && row.node.kind === "path" ? swatchColor(row.node.path) : undefined}
                            collapsed={collapsed.has(row.id)}
                            selected={selected.has(row.id)}
                            group={row.kind !== "mask" && row.node.kind === "group" ? row.node.group : undefined}
                            colors={colors}
                            dropZone={drag && hover?.index === i ? hover.zone : null}
                            onToggleCollapse={toggleCollapse}
                            onToggleVisible={(g) => onVectorMemberAction?.({ type: "setVectorGroupProps", groupId: g.id, visible: g.visible === false })}
                            onToggleLock={(g) => onVectorMemberAction?.({ type: "setVectorGroupProps", groupId: g.id, locked: !g.locked })}
                            isImage={row.kind === "image"}
                            isText={row.kind === "text"}
                            isMask={row.kind === "mask"}
                            maskInverted={row.kind === "mask" ? row.mask.inverted === true : undefined}
                            onToggleMaskInverted={row.kind === "mask" && onVectorMemberAction
                                ? () => toggleMaskInverted(row.parentId, row.id)
                                : undefined}
                            memberHidden={row.kind !== "group" && row.kind !== "mask" && memberVisibility ? !memberVisibility.isVisible(row.id) : undefined}
                            onToggleMemberVisible={row.kind !== "group" && row.kind !== "mask" && memberVisibility ? () => memberVisibility.onToggle(row.id) : undefined}
                            memberLocked={row.kind !== "group" && row.kind !== "mask" && memberVisibility ? memberVisibility.isLocked(row.id) : undefined}
                            onToggleMemberLock={row.kind !== "group" && row.kind !== "mask" && memberVisibility ? () => memberVisibility.onToggleLock(row.id) : undefined}
                            renameTrigger={renaming.id === row.id ? renaming.n : 0}
                            onRename={!onVectorMemberAction || row.kind === "mask" ? undefined
                                : row.kind === "group" ? (name) => onVectorMemberAction({ type: "setVectorGroupProps", groupId: row.id, name })
                                : (name) => onVectorMemberAction({ type: "setVectorMemberName", memberId: row.id, name })}
                            onRemove={() => row.kind === "mask" ? removeMask(row.parentId, row.id)
                                : row.kind === "group" ? onVectorMemberAction?.({ type: "removeVectorGroup", groupId: row.id })
                                : row.kind === "image" ? onDeleteImage?.(row.id)
                                : row.kind === "text" ? onDeleteText?.(row.id)
                                : onDeleteMember(row.id)}
                        />
                    ))}
                </View>
            )}
        </View>
    )
})

const Row = memo(function Row({
    row, top, label, swatch, isImage, isText, memberHidden, onToggleMemberVisible, memberLocked, onToggleMemberLock,
    isMask, maskInverted, onToggleMaskInverted,
    collapsed, selected, group, colors, dropZone,
    onToggleCollapse, onToggleVisible, onToggleLock, renameTrigger, onRename, onRemove,
}: {
    row: FrameTreeRow
    top: number
    label: string
    swatch?: string
    /** An image glyph instead of a swatch. */
    isImage?: boolean
    isText?: boolean
    /** Own glyph, an invert toggle, no eye. */
    isMask?: boolean
    maskInverted?: boolean
    onToggleMaskInverted?: () => void
    /** Undefined: no member eye or lock. */
    memberHidden?: boolean
    onToggleMemberVisible?: () => void
    memberLocked?: boolean
    onToggleMemberLock?: () => void
    collapsed: boolean
    selected: boolean
    group?: VectorGroup
    colors: ReturnType<typeof useColors>
    dropZone: "before" | "into" | "after" | null
    onToggleCollapse: (id: string) => void
    onToggleVisible: (g: VectorGroup) => void
    onToggleLock: (g: VectorGroup) => void
    /** A double-click on the name edits it inline, as a layer's.
     * Absent: read-only (a mask, which its mode names). */
    onRename?: (name: string) => void
    /** Each new value opens the rename (the list spotted the double-click). */
    renameTrigger: number
    onRemove: () => void
}) {
    const hidden = group?.visible === false || memberHidden === true
    return (
        <View
            testID={`vfrow-${row.id}`}
            style={{
                position: "absolute", left: 0, top, right: 0, height: ROW_H,
                flexDirection: "row", alignItems: "center",
                paddingLeft: 4 + row.depth * INDENT, paddingRight: 4,
                borderRadius: 4,
                backgroundColor: selected ? colors.surfaceHover : "transparent",
                opacity: hidden ? 0.45 : 1,
                // Uniform: per-side borders are not supported.
                ...(dropZone === "into" ? { borderWidth: 1, borderColor: colors.accent } : {}),
            }}
        >
            {/* Bars: per-side borders are not supported. */}
            {dropZone === "before" && (
                <View style={{ position: "absolute", left: 0, right: 0, top: 0, height: 2, backgroundColor: colors.accent, pointerEvents: "none" }} />
            )}
            {dropZone === "after" && (
                <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 2, backgroundColor: colors.accent, pointerEvents: "none" }} />
            )}
            {row.kind === "group" ? (
                <Pressable
                    testID={`vfrow-caret-${row.id}`}
                    onPress={() => onToggleCollapse(row.id)}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                    style={LEAD_SLOT}
                >
                    <Icon name={collapsed ? "ui-chevron-right" : "ui-chevron-down"} size={11} color={colors.textSecondary} />
                </Pressable>
            ) : isImage ? (
                <View style={LEAD_SLOT}>
                    <Icon name="ui-image" size={12} color={colors.textSecondary} />
                </View>
            ) : isText ? (
                <View style={LEAD_SLOT}>
                    <Icon name="ui-type" size={12} color={colors.textSecondary} />
                </View>
            ) : isMask ? (
                <View style={LEAD_SLOT}>
                    <Icon name="ui-layers" size={12} color={colors.textSecondary} />
                </View>
            ) : (
                <View style={LEAD_SLOT}>
                    <View testID={`vfrow-swatch-${row.id}`} style={{ width: 12, height: 12, borderRadius: 3, backgroundColor: swatch, borderWidth: 1, borderColor: colors.border }} />
                </View>
            )}

            <NodeListRowLabel
                testID={`vfrow-label-${row.id}`}
                editTestID={`vfrow-name-input-${row.id}`}
                name={label}
                onRename={onRename}
                editTrigger={renameTrigger}
                fontSize={12}
                color={colors.text}
            />

            {isMask && onToggleMaskInverted && (
                <Pressable
                    testID={`vfrow-invert-${row.id}`}
                    onPress={onToggleMaskInverted}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                    style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}
                >
                    <Icon name="ui-contrast" size={12} color={maskInverted ? colors.accent : colors.textSecondary} />
                </Pressable>
            )}

            {!group && onToggleMemberVisible && (
                <Pressable
                    testID={`vfrow-eye-${row.id}`}
                    onPress={onToggleMemberVisible}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                    style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}
                >
                    <Icon name={memberHidden ? "ui-eye-closed" : "ui-eye"} size={12} color={colors.textSecondary} />
                </Pressable>
            )}
            {!group && onToggleMemberLock && (
                <Pressable
                    testID={`vfrow-lock-${row.id}`}
                    onPress={onToggleMemberLock}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                    style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}
                >
                    <Icon name={memberLocked ? "ui-lock" : "ui-unlock"} size={12} color={colors.textSecondary} />
                </Pressable>
            )}

            {group && (
                <>
                    <Pressable
                        testID={`vfrow-eye-${row.id}`}
                        onPress={() => onToggleVisible(group)}
                        onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                        style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}
                    >
                        <Icon name={group.visible === false ? "ui-eye-closed" : "ui-eye"} size={12} color={colors.textSecondary} />
                    </Pressable>
                    <Pressable
                        testID={`vfrow-lock-${row.id}`}
                        onPress={() => onToggleLock(group)}
                        onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                        style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}
                    >
                        <Icon name={group.locked ? "ui-lock" : "ui-unlock"} size={12} color={colors.textSecondary} />
                    </Pressable>
                </>
            )}

            {/* The ✕ deletes, as Delete does (#987): a group with everything in
                it. Ungroup is the toolbar's; out of the Frame is a drag. */}
            <Tooltip id={row.kind === "group" ? "frameContents.deleteGroup" : row.kind === "mask" ? "frameContents.deleteMask" : "frameContents.delete"} testID={`vfrow-remove-tip-${row.id}`}>
                <Pressable
                    testID={`vfrow-remove-${row.id}`}
                    onPress={onRemove}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                    style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}
                >
                    <Text style={{ color: colors.textSecondary, fontSize: 13 }}>✕</Text>
                </Pressable>
            </Tooltip>
        </View>
    )
})
