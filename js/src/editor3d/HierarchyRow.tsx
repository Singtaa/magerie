// One row of the Hierarchy panel (HierarchyPanel.tsx): a folder (grip, fold
// arrow, name, how many of its items show, lock, eye) or an item (grip,
// name, detail, mark, count, lock, eye), indented one column per folder it
// is in. Read-only rows have no grip, lock or rename. The eye is a View, not
// a Pressable: the panel paints a drag down the eyes, so it takes the press
// and the capture itself.
//
// The name comes first (prefer removing to adding): an item's count, its
// lock and its eye show while the pointer is on the row, the lock and the
// eye at rest too when they say something (a locked item, a hidden one), as
// in Figma's layers. The grip keeps its column and shows on hover, so the
// names never move. The eye is last, so it stands in one column whatever
// else shows.

import React from "react"
import { View, Text, Pressable, Icon, Keycap, NodeListRowLabel, NodeListRowToggle, SectionLabel } from "../components"
import { Tooltip } from "../tooltip"
import type { DragHandleProps } from "../components"
import { useColors, useOverlay, useSizing, useTheme } from "../theme"
import type { PointerEvent } from "../styles"
import { allSomeNone } from "./hierarchyTree"
import type { HierarchyLit, HierarchyRow as Row } from "./types"

export const HIERARCHY_ROW_HEIGHT = 28
/** A row's padding at each end: its first icon and its lock's glyph sit this far in. */
export const ROW_INSET = 4
const EYE = 20
const COUNT = 40  // "12.4k", "12/51": the counts one column
const DETAIL = 64
// Keycap sm's side padding: the mark's width is its label's plus twice this.
const MARK_PAD = 6

/** What a row reports to the panel. */
export type RowAction =
    | { type: "select"; shift: boolean }
    | { type: "fold" }
    | { type: "lock" }
    | { type: "rename"; name: string }
    | { type: "menu"; x: number; y: number }
    | { type: "hover"; on: boolean }

export type EyePhase = "down" | "move" | "up" | "lost"

export interface HierarchyRowProps {
    row: Row
    /** Each item's shown state, a paint drag's pending one first. */
    shown: (key: string) => boolean
    lit: HierarchyLit
    /** Absent: no lock column. */
    locked?: (key: string) => boolean
    readOnly: boolean
    /** False: no eye. */
    eyes: boolean
    /** `${rowTestID}-${itemWord}-<key>`, `${rowTestID}-group-<folder>`. */
    rowTestID: string
    itemWord: string
    /** Bumped to open the rename. */
    renameTrigger?: number
    dragHandleProps?: DragHandleProps
    onAction: (row: Row, action: RowAction) => void
    onEye: (row: Row, phase: EyePhase, e: PointerEvent) => void
}

export const HierarchyRow = React.memo(function HierarchyRow({
    row, shown, lit, locked, readOnly, eyes, rowTestID, itemWord, renameTrigger, dragHandleProps, onAction, onEye,
}: HierarchyRowProps) {
    const theme = useTheme()
    const colors = useColors()
    const sizing = useSizing()
    const overlay = useOverlay()
    const isFolder = row.kind === "folder"
    const id = isFolder ? `group-${row.folder}` : `${itemWord}-${row.item.key}`
    const eyeID = isFolder ? `group-eye-${row.folder}` : `${itemWord}-eye-${row.item.key}`
    // The item's name and rename keep the older word order: `part-name-3`.
    const nameID = isFolder ? `${id}-name` : `${itemWord}-name-${row.item.key}`
    const renameID = isFolder ? `${id}-rename` : `${itemWord}-rename-${row.item.key}`
    const members = isFolder ? row.items : [row.item]
    const visible = allSomeNone(members.map(p => shown(p.key)))
    const showLock = !readOnly && locked !== undefined
    const isLocked = showLock && members.every(p => locked!(p.key))
    const dim = visible === "none"
    // On a lit fill, all or some, every text and glyph is the full text
    // colour: the secondary grey fails AA there (3.8 on surfaceActive).
    const quiet = lit !== "none" ? colors.text : colors.textSecondary
    const shift = React.useRef(false)
    // A press that starts on the grip is a drag, not a click on the row.
    const gripDown = React.useRef(false)
    const fromGrip = React.useRef(false)
    const eyeEvent = (phase: EyePhase) => (e: PointerEvent) => {
        if (phase === "down" && e.button === 0 && !e.altKey) setEyeHeld(true)
        else if (phase === "up" || phase === "lost") setEyeHeld(false)
        onEye(row, phase, e)
    }
    const rename = (name: string) => onAction(row, { type: "rename", name })
    const markLabelShown = React.useRef<string | undefined>(undefined)
    const detail = isFolder ? "" : row.item.detail ?? ""
    const mark = isFolder ? undefined : row.item.mark
    const markColor = isFolder ? undefined : row.item.markColor
    const markName = isFolder ? undefined : row.item.markName
    // The name column's width at rest, with the mark beside it (the hover
    // narrows it, and the mark keeps what it showed at rest).
    const [nameWidth, setNameWidth] = React.useState(0)
    // On the row; or painting from its eye, which keeps its capture while the
    // pointer is on other rows.
    const [hover, setHover] = React.useState(false)
    const [eyeHeld, setEyeHeld] = React.useState(false)
    const open = hover || eyeHeld
    const showEye = eyes && (open || visible !== "all")
    const showLockNow = showLock && (open || isLocked)
    // A folder's "3/4" says what is hidden, so it stays; an item's count is
    // a detail for the hover, and an item with none keeps its row as it was.
    const showCount = isFolder || (open && row.item.count !== "")
    const keycapWidth = (label: string) => (magerie.measureText(label, { fontSize: theme.typography.fontSizeSm })?.width ?? Infinity) + 2 * MARK_PAD
    // The mark says markName where the row has room for it beside the
    // item's whole name, else mark. The room (the name column plus the mark
    // as it is) is the same whichever the mark shows, so it never flips.
    const showName = (() => {
        if (mark === undefined || !markName || nameWidth <= 0 || row.kind !== "item") return false
        const shown = markLabelShown.current ?? mark
        const room = nameWidth + keycapWidth(shown)
        const nameNeeds = magerie.measureText(row.item.name, { fontSize: theme.typography.fontSizeMd })?.width ?? Infinity
        return nameNeeds + theme.spacing.xs + keycapWidth(markName) <= room
    })()
    const markLabel = showName ? markName : mark
    markLabelShown.current = markLabel
    return (
        <Pressable
            testID={`${rowTestID}-${id}`}
            onPressIn={e => { shift.current = e.shiftKey; fromGrip.current = gripDown.current; gripDown.current = false }}
            onPress={() => { if (!fromGrip.current) onAction(row, { type: "select", shift: shift.current }) }}
            onPointerDown={readOnly ? undefined : e => { if (e.button === 2) onAction(row, { type: "menu", x: e.x, y: e.y }) }}
            onPointerEnter={() => { setHover(true); onAction(row, { type: "hover", on: true }) }}
            onPointerLeave={() => { setHover(false); onAction(row, { type: "hover", on: false }) }}
            style={({ hovered }) => ({
                height: HIERARCHY_ROW_HEIGHT, flexDirection: "row" as const, alignItems: "center" as const, gap: theme.spacing.xs,
                // The eye's glyph, last, on the same inset as the first icon.
                paddingLeft: ROW_INSET, paddingRight: ROW_INSET - (EYE - sizing.iconSizeSm) / 2, borderRadius: sizing.radiusSm,
                backgroundColor: lit === "all" ? colors.accentFill : lit === "some" ? colors.surfaceActive : hovered ? overlay.titlebarButtonHover : "transparent",
            })}
        >
            {/* One column per folder: a folder's arrow stands over its items' grips. */}
            {row.depth > 0 && <View style={{ width: row.depth * (sizing.iconSizeSm + theme.spacing.xs) - theme.spacing.xs }} />}
            {!readOnly && (
                <View testID={`${rowTestID}-${id}-grip`}
                      onPointerDown={dragHandleProps ? e => { gripDown.current = true; dragHandleProps.onPointerDown(e) } : undefined}
                      style={{ width: sizing.iconSizeSm, alignItems: "center", opacity: dragHandleProps && open ? 1 : 0 }}>
                    <Icon name="ui-grip-vertical" size={sizing.iconSizeSm} color={quiet} />
                </View>
            )}
            {isFolder && (
                // Its own press: the row under it would select the folder too.
                <Pressable testID={`${rowTestID}-${id}-fold`} onPointerDown={e => e.stopPropagation()} onPress={() => onAction(row, { type: "fold" })}>
                    <Icon name={row.folded ? "ui-chevron-right" : "ui-chevron-down"} size={sizing.iconSizeSm} color={quiet} />
                </Pressable>
            )}
            <View onLayout={e => { if (!open) setNameWidth(e.width) }} style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" }}>
                {readOnly ? (
                    // A plain label: the press is the row's.
                    <View testID={`${rowTestID}-${nameID}`} style={{ flex: 1, minWidth: 0 }}>
                        {isFolder ? <SectionLabel color={dim ? quiet : colors.text}>{row.name}</SectionLabel> : (
                            <Text testID={`${rowTestID}-${nameID}-text`} numberOfLines={1} style={{ fontSize: theme.typography.fontSizeMd, color: dim ? quiet : colors.text }}>{row.item.name}</Text>
                        )}
                    </View>
                ) : (
                    <NodeListRowLabel testID={`${rowTestID}-${nameID}`} editTestID={`${rowTestID}-${renameID}`}
                                      display={isFolder ? name => <SectionLabel color={dim ? quiet : colors.text}>{name}</SectionLabel> : undefined}
                                      name={isFolder ? row.name : row.item.name} fontSize={theme.typography.fontSizeMd} color={dim ? quiet : colors.text}
                                      editTrigger={renameTrigger} onRename={rename} />
                )}
            </View>
            {detail !== "" && (
                <Text testID={`${rowTestID}-${itemWord}-detail-${isFolder ? "" : row.item.key}`} numberOfLines={1}
                      style={{ width: DETAIL, textAlign: "right", fontSize: theme.typography.fontSizeSm, color: quiet }}>
                    {detail}
                </Text>
            )}
            {mark !== undefined && (
                <Tooltip title={row.kind === "item" ? row.item.markTooltip : undefined} disabled={row.kind !== "item" || !row.item.markTooltip}>
                    <Keycap testID={`${rowTestID}-${id}-mark`} textTestID={`${rowTestID}-${id}-mark-text`} label={markLabel}
                            {...(markColor ? { backgroundColor: markColor, color: colors.textInverse } : {})} />
                </Tooltip>
            )}
            {showCount && <Text testID={`${rowTestID}-${id}-count`} numberOfLines={1}
                  style={{ width: COUNT, textAlign: "right", fontSize: theme.typography.fontSizeSm, color: quiet }}>
                {isFolder ? `${members.filter(p => shown(p.key)).length}/${members.length}` : row.item.count}
            </Text>}
            {showLockNow && (
                <NodeListRowToggle testID={`${rowTestID}-${id}-lock`} icon={isLocked ? "ui-lock" : "ui-unlock"} active={isLocked} dimWhenInactive
                                   onPress={() => onAction(row, { type: "lock" })} />
            )}
            {showEye && <View testID={`${rowTestID}-${eyeID}`}
                  onPointerDown={eyeEvent("down")} onPointerMove={eyeEvent("move")} onPointerUp={eyeEvent("up")} onLostPointerCapture={eyeEvent("lost")}
                  style={{ width: EYE, height: EYE, alignItems: "center", justifyContent: "center", opacity: visible === "some" ? 0.6 : 1 }}>
                <Icon name={visible === "none" ? "ui-eye-closed" : "ui-eye"} size={sizing.iconSizeSm} color={dim ? quiet : colors.text} />
            </View>}
        </Pressable>
    )
})
