// The Hierarchy panel (README.md), data-agnostic: the caller's items in their
// folders (hierarchyTree.ts), each row with an eye, a count and, unless
// read-only, a grip and a lock. An eye click hides or shows; a drag down the
// eyes paints every row it crosses one way; Alt-click shows only that row
// (again: every item); each is one `eye` action. A row click or Shift-click
// is a `select`, hover is reported, the search keeps the matches under their
// folders, and folds are the panel's own (kept by `foldMemory`). Read-only
// drops rename, reorder, lock and the row menu. One left edge for every
// piece: EDGE. HierarchyDock docks it at an editor's right.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, BodyText, SearchField, ScrollableReorderableList } from "../components"
import type { ReorderableRenderItemInfo } from "../components"
import { useColors, useSizing, useTheme } from "../theme"
import type { LayoutEvent, PointerEvent } from "../styles"
import { HierarchyRow, HIERARCHY_ROW_HEIGHT, ROW_INSET } from "./HierarchyRow"
import type { EyePhase, RowAction } from "./HierarchyRow"
import { buildRows, hierarchyRowKey, isUnder, itemsOfRow, moveResult, parentFolder, refolder, soloSet } from "./hierarchyTree"
import type { HierarchyDockProps, HierarchyLit, HierarchyPanelProps, HierarchyRow as Row } from "./types"

export const HIERARCHY_PANEL_WIDTH = 300

// Folded folders, by foldMemory: kept while the app runs.
const foldsByMemory = new Map<string, Set<string>>()

export function HierarchyPanel({
    title, items, shown, lit, locked, readOnly = false, eyes = true, onAction, testID, rowTestID, itemWord, foldMemory,
    renameRequest, emptyText, noMatchText, searchPlaceholder, detail, footer,
}: HierarchyPanelProps) {
    const theme = useTheme()
    const colors = useColors()
    const sizing = useSizing()
    const listTestID = `${testID}-list`
    const [folded, setFolded] = useState<Set<string>>(() => (foldMemory && foldsByMemory.get(foldMemory)) || new Set())
    const keepFolds = (next: Set<string>) => {
        if (foldMemory) foldsByMemory.set(foldMemory, next)
        return next
    }
    const [query, setQuery] = useState("")
    const rows = useMemo(() => buildRows(items, folded, query), [items, folded, query])
    const [listHeight, setListHeight] = useState(0)
    // A paint drag down the eyes: what each touched item will be.
    const [pending, setPending] = useState<Map<string, boolean> | null>(null)
    const paint = useRef<{ to: boolean; touched: Map<string, boolean>; last: number } | null>(null)
    const rowsRef = useRef(rows)
    rowsRef.current = rows
    const itemsRef = useRef(items)
    itemsRef.current = items
    const shownRef = useRef(shown)
    shownRef.current = shown
    const onActionRef = useRef(onAction)
    onActionRef.current = onAction
    const isShown = useCallback((key: string) => pending?.get(key) ?? shownRef.current(key), [pending, shown])

    // A folder renamed or moved keeps its folds, and its folders'.
    const refold = (from: string, to: string) => setFolded(prev => keepFolds(new Set([...prev].map(f => isUnder(f, from) ? refolder(f, from, to) : f))))
    // A folder about to be renamed (a new one included) opens.
    useEffect(() => {
        if (!renameRequest?.key.startsWith("g:")) return
        const folder = renameRequest.key.slice(2)
        setFolded(prev => prev.has(folder) ? keepFolds(new Set([...prev].filter(f => f !== folder))) : prev)
    }, [renameRequest])

    const send = (set: Array<{ key: string; shown: boolean }>) => {
        if (set.length > 0) onActionRef.current({ type: "eye", set })
    }
    // The row under the pointer, by index into the rows; -1 off them.
    const rowAt = (e: PointerEvent): number => {
        const list = magerie.findElementByTestId(`${listTestID}-scroll`)
        const rect = list?.getScreenRect()
        if (!rect) return -1
        const i = Math.floor((e.y - rect.y + (list?.getScrollOffset?.()?.y ?? 0)) / HIERARCHY_ROW_HEIGHT)
        return i >= 0 && i < rowsRef.current.length ? i : -1
    }
    // Every row from the last one painted to this one: a quick drag skips none.
    const touch = (to: number) => {
        const p = paint.current
        if (!p || to < 0) return
        const from = p.last < 0 ? to : p.last
        for (let i = Math.min(from, to); i <= Math.max(from, to); i++)
            for (const item of itemsOfRow(rowsRef.current[i])) p.touched.set(item.key, p.to)
        p.last = to
        setPending(new Map(p.touched))
    }
    const onEye = useCallback((row: Row, phase: EyePhase, e: PointerEvent) => {
        if (phase === "down") {
            if (e.button !== 0) return
            e.stopPropagation()
            const members = itemsOfRow(row)
            if (e.altKey) {
                send(soloSet(itemsRef.current, shownRef.current, members.map(p => p.key)))
                return
            }
            e.currentTarget?.setPointerCapture?.()
            paint.current = { to: !members.some(p => shownRef.current(p.key)), touched: new Map(), last: -1 }
            touch(rowsRef.current.findIndex(r => hierarchyRowKey(r) === hierarchyRowKey(row)))
        } else if (phase === "move") {
            if (paint.current) touch(rowAt(e))
        } else {
            const p = paint.current
            paint.current = null
            setPending(null)
            if (!p || phase === "lost") return
            send([...p.touched].filter(([key, to]) => shownRef.current(key) !== to).map(([key, to]) => ({ key, shown: to })))
        }
    }, [])

    const onRowAction = useCallback((row: Row, action: RowAction) => {
        const keys = itemsOfRow(row).map(p => p.key)
        const act = onActionRef.current
        if (action.type === "fold") {
            if (row.kind !== "folder") return
            setFolded(prev => {
                const next = new Set(prev)
                if (!next.delete(row.folder)) next.add(row.folder)
                return keepFolds(next)
            })
        } else if (action.type === "select") act({ type: "select", row, keys, shift: action.shift })
        else if (action.type === "hover") act({ type: "hover", row, on: action.on })
        else if (action.type === "lock") act({ type: "lock", row, keys })
        else if (action.type === "menu") act({ type: "menu", row, x: action.x, y: action.y })
        else if (action.type === "rename") {
            const name = action.name.trim()
            if (!name) return
            if (act({ type: "rename", row, name }) === true && row.kind === "folder") {
                const parent = parentFolder(row.folder)
                refold(row.folder, parent === "" ? name : `${parent}/${name}`)
            }
        }
    }, [])

    const onReorder = useCallback((from: number, to: number) => {
        const move = moveResult(rowsRef.current, itemsRef.current, from, to)
        if (move && onActionRef.current({ type: "move", move }) === true && move.folder) refold(move.folder.from, move.folder.to)
    }, [])

    // Always dragHandle: without it the whole row is the drag target and
    // takes the press. Read-only rows have no grip, so nothing drags.
    const reorderable = !readOnly && query.trim() === ""
    const litOf = (row: Row): HierarchyLit => {
        const each = itemsOfRow(row).map(p => lit(p.key))
        return each.every(l => l === "all") ? "all" : each.every(l => l === "none") ? "none" : "some"
    }
    const renderItem = ({ item, dragHandleProps }: ReorderableRenderItemInfo<Row>) => (
        <HierarchyRow row={item} shown={isShown} lit={litOf(item)} locked={locked} readOnly={readOnly} eyes={eyes}
                      rowTestID={rowTestID} itemWord={itemWord}
                      renameTrigger={renameRequest?.key === hierarchyRowKey(item) ? renameRequest.seq : undefined}
                      dragHandleProps={reorderable ? dragHandleProps : undefined}
                      onAction={onRowAction} onEye={onEye} />
    )

    // One edge: the title, the search field, the rows, the empty text and
    // the footer start EDGE in from the panel's side, and end EDGE from the
    // other.
    const EDGE = theme.spacing.md
    const shownCount = items.filter(p => shown(p.key)).length
    return (
        // Focusable: a press on a row takes the keys from the search field, so
        // the editor's keys work after a search.
        <View testID={`${testID}-panel`} focusable onPointerDown={e => e.stopPropagation()}
              style={{ flex: 1, backgroundColor: colors.background, borderColor: colors.border, borderWidth: 1, borderRadius: sizing.radiusMd, overflow: "hidden" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.sm, paddingHorizontal: EDGE, height: sizing.rowHeight }}>
                <Text testID={`${testID}-title`} style={{ flex: 1, fontSize: theme.typography.fontSizeLg, fontWeight: "semibold", color: colors.text }}>{title}</Text>
                {items.length > 0 && (
                    <Text testID={`${testID}-shown`} style={{ fontSize: theme.typography.fontSizeSm, color: colors.textSecondary }}>
                        {eyes ? `${shownCount} of ${items.length} shown` : `${items.length} ${itemWord}${items.length === 1 ? "" : "s"}`}
                    </Text>
                )}
            </View>
            {items.length === 0 ? (
                <View style={{ flex: 1, paddingHorizontal: EDGE, paddingVertical: theme.spacing.sm }}>
                    <BodyText testID={`${testID}-none`} style={{ fontSize: theme.typography.fontSizeMd, color: colors.textSecondary }}>
                        {emptyText}
                    </BodyText>
                </View>
            ) : (
                <>
                    <View testID={`${testID}-search-field`}
                          style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.xs, marginHorizontal: EDGE, paddingHorizontal: theme.spacing.sm,
                                   height: sizing.controlHeight, borderRadius: sizing.radiusSm, backgroundColor: colors.surface }}>
                        <SearchField testID={`${testID}-search`} value={query} placeholder={searchPlaceholder} onChangeText={setQuery}
                                     fontSize={theme.typography.fontSizeMd} />
                    </View>
                    {/* A row's lit fill reaches ROW_INSET past the edge, so its icons stand on it. */}
                    <View testID={`${testID}-rows`} style={{ flex: 1, marginTop: theme.spacing.sm, paddingHorizontal: EDGE - ROW_INSET }}
                          onLayout={(e: LayoutEvent) => setListHeight(e.height)}>
                        {rows.length === 0 ? (
                            <View style={{ paddingVertical: theme.spacing.sm, paddingHorizontal: ROW_INSET }}>
                                <Text testID={`${testID}-no-match`} style={{ fontSize: theme.typography.fontSizeMd, color: colors.textSecondary }}>
                                    {noMatchText}
                                </Text>
                            </View>
                        ) : listHeight > 0 && (
                            <ScrollableReorderableList testID={listTestID} data={rows} itemHeight={HIERARCHY_ROW_HEIGHT} viewportHeight={listHeight}
                                                       keyExtractor={hierarchyRowKey} onReorder={onReorder} dragHandle renderItem={renderItem} />
                        )}
                    </View>
                </>
            )}
            {detail && (
                <>
                    <View style={{ height: 1, backgroundColor: colors.border }} />
                    {detail}
                </>
            )}
            {footer && (
                <>
                    <View style={{ height: 1, backgroundColor: colors.border }} />
                    {footer}
                </>
            )}
        </View>
    )
}

/** The panel's place in an editor: at the right, under the title bar. */
export function HierarchyDock({ testID, top, children }: HierarchyDockProps) {
    const theme = useTheme()
    return (
        <View testID={testID} style={{ position: "absolute", right: theme.spacing.md, width: HIERARCHY_PANEL_WIDTH, top, bottom: theme.spacing.md }}>
            {children}
        </View>
    )
}
