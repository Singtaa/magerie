// The Spreadsheet node's body (#1088): the native grid over the node's
// workbook (sheet/sheetDirectory.ts), with Sheets / Excel selection and
// navigation, editing in the cell and a formula bar. The selection and scroll
// live in the workbook, so a click, a drag or a key changes them natively and
// the grid repaints with no React render; only the formula bar re-reads.
//
// Two-click model, as the Terminal: unselected, the grid is hit-test
// transparent, so a click selects the node and a drag moves it. Selected, the
// grid owns the pointer, and as the sole selection it takes keyboard focus.
// While it has focus the board's single-key tools stand down (the text-input
// flag), so every key reaches the grid; Cmd+Z and Cmd+Shift+Z still walk the
// app's history. Typing replaces the active cell, Enter or F2 edits it, a
// double-click too; each committed edit is one undo step (spreadsheet/sheetHistory.ts).

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, TextInput, Button, isContextClick, useContextMenuOptional, useAppOverlay, ColorPickerPanel, ColorPickerPopover, computeColorPickerPosition } from "../../components"
import { useColors, useNodeGraph, useSizing, useTypography } from "../../theme"
import { useKeybindingsCommandsOptional, useScope, useShortcut } from "../../keybindings"
import type { ActionLog } from "../../actions"
import { CMD, useRunCommand } from "../../commands"
import { localPointer, isWindowsPlatform, commandKeyHeld, pressTime, isDoublePress } from "../../utils"
import type { PressTime } from "../../utils"
import { SpreadsheetGrid, sheetForNode, copySelection, commitSheetChange } from "../../spreadsheet"
import { onSheetChange } from "../../sheet"
import type { SpreadsheetElement, TextInputElement } from "../../magerie"
import type { SharedTransform, PointerEvent, KeyboardEvent, ScrollEvent } from "../../styles"
import type { SpreadsheetNodeParams } from "../../node-types"
import { useNodeShell, useResize } from "../hooks"
import { calculateNodeMinSize } from "../nodeFactory"
import { NodeTitlePill } from "../Node"
import { StaleDot } from "../NodeBadges"
import { NODE_WIDTH, NODE_HEIGHT, RESIZE_HANDLE_SIZE, type GraphNode, type NodeChromeHandlers } from "../types"
import type { NodeBodyProps } from "../graphNodeSlotCtx"
import { SheetTabs } from "./SheetTabs"
import { pasteIntoSheet } from "./sheetPaste"
import { sheetMenuItems, tabMenuItems } from "./sheetMenu"
import { sheetFormatMenuItems } from "./sheetFormatMenu"
import { toggleMark } from "./markdownKeys"
import { boardNow } from "../../determinism"

/** The editor box's own inset: its padding (the accent edge paints over it). */
const EDITOR_BOX_PADDING = 2

/** The cell editor's text laid out as the grid lays out the cell's lines,
 *  from the grid's own metrics and its rule for where the text starts
 *  (several lines at the top, one in the cell's alignment): `margin` above
 *  and below the field's text, `shift` the whole points the cell's
 *  alignment moves it down (the fraction stays in `margin`, inside the field,
 *  which a layout position would snap), and `height` what the box needs, the
 *  same as a row fitted to the lines. Before the grid has drawn, the box
 *  keeps its cell's size. */
function editorLines(grid: SpreadsheetElement | null, row: number, column: number, text: string): { height: number; margin: number; shift: number } {
    const m = grid?.getLineMetrics()
    if (!m) return { height: 0, margin: EDITOR_BOX_PADDING, shift: 0 }
    const lines = text.split("\n").length
    const margin = Math.max(EDITOR_BOX_PADDING, m.margin)
    const shift = Math.max(0, Math.round((grid?.textTop(row, column, lines) ?? margin) - margin))
    return { height: Math.ceil(shift + margin + m.first + (lines - 1) * m.stride + margin), margin, shift }
}

/** A link's address as its chip shows it: without the scheme or a lone
 *  trailing slash, at most 40 characters. */
function linkLabel(url: string): string {
    const bare = url.replace(/^(https?:\/\/|mailto:)/i, "").replace(/\/$/, "")
    return bare.length > 40 ? `${bare.slice(0, 39)}\u2026` : bare
}
import { LAST_COLUMN, LAST_ROW, columnLabel, inRange, onEachRange, rangesJoin, selectedRanges, wholeTracks, type Axis } from "./sheetRange"

// A mouse wheel's notch moves three default rows (25 points each), as
// Excel's does. The platforms send a notch as 10 points a line (Mac,
// MetalView.mm) or 40 (Windows, WindowsPointer.cpp).
const WHEEL_NOTCH_POINTS = 3 * 25
// A selection or fill drag held past the cells scrolls toward the pointer,
// faster the farther past the edge: EDGE_SCROLL_BASE points a second at the
// edge, EDGE_SCROLL_RATE more per point past it, up to EDGE_SCROLL_MAX.
const EDGE_SCROLL_BASE = 120
const EDGE_SCROLL_RATE = 12
const EDGE_SCROLL_MAX = 2400
const EDGE_SCROLL_TICK_MS = 16

const NAV_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown"])
// Two presses on one cell within this many ms edit it.
const DOUBLE_PRESS_MS = 400
// A header press this close to a track's edge resizes the track.
const EDGE_GRAB = 4
// The smallest a dragged column or row gets.
const MIN_TRACK = 8

interface TrackEdge {
    axis: Axis
    /** The track whose far edge is under the pointer. */
    index: number
    /** Its near edge, in the grid's space. */
    origin: number
}

interface CellEdit {
    row: number
    column: number
    /** The text it opened with (the cell's, or the key that started it). */
    seed: string
}

interface SpreadsheetNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    /** Gates the keyboard grab: a group selection must not steal keys. */
    isSoleSelected?: boolean
    isDragging?: boolean
    isHidden?: boolean
    chrome: NodeChromeHandlers
    /** Where committed edits go as undo steps. */
    actionLog?: ActionLog
    sharedTransform?: SharedTransform
    renameTrigger?: number
}

/** The grid's testID: the element that takes focus and keys. */
function spreadsheetGridTestId(nodeId: string): string {
    return `spreadsheet-grid-${nodeId}`
}

const SpreadsheetNode = memo(function SpreadsheetNode({
    node,
    getScale,
    isSelected,
    isSoleSelected,
    isDragging: isDraggingProp,
    isHidden,
    chrome,
    actionLog,
    sharedTransform,
    renameTrigger,
}: SpreadsheetNodeProps) {
    const { onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd, onHover, onHoverEnd, onRename } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const sizing = useSizing()
    const typo = useTypography()
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT
    const params = (node.params ?? {}) as Partial<SpreadsheetNodeParams>
    const fontSize = params.fontSize ?? 13
    const gridTestId = spreadsheetGridTestId(node.id)
    const editorTestId = `spreadsheet-editor-${node.id}`

    // The workbook outlives this mount (a remount or an undone delete finds it).
    const sheetId = useMemo(() => sheetForNode(node.id) ?? "", [node.id])
    const gridRef = useRef<SpreadsheetElement | null>(null)
    const runCommand = useRunCommand()
    // Provider-optional, as every node body is: a board mounted without
    // keybindings (a test harness) still renders the sheet.
    const setTextInputFocused = useKeybindingsCommandsOptional()?.setTextInputFocused
    const focusGained = useCallback(() => setTextInputFocused?.(true), [setTextInputFocused])
    const focusLost = useCallback(() => setTextInputFocused?.(false), [setTextInputFocused])

    // As the SOLE selection it takes focus; otherwise it hands focus back.
    // Both hops are deferred out of the selection mutation (as the Terminal).
    useEffect(() => {
        const t = setTimeout(() => {
            if (isSoleSelected) magerie.setFocusByTestId(gridTestId)
            else if (magerie.getFocusedTestId() === gridTestId) magerie.setFocusByTestId("node-graph")
        }, 0)
        return () => clearTimeout(t)
    }, [isSoleSelected, gridTestId])

    const { dragHandlers, bodyStandsDown, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id,
        isSelected,
        onSelect,
        onMove,
        onDragStart,
        onDragEnd,
        onClickEnd,
        onContextMenu,
        isDragging: isDraggingProp,
    })

    // The formula bar re-reads the workbook on each render; a selection
    // change renders it with this tick (the grid itself needs none).
    const [, setViewTick] = useState(0)
    const refresh = useCallback(() => setViewTick(t => t + 1), [])
    // A change made elsewhere (Undo and Redo, an agent's edit) shows in it too.
    useEffect(() => onSheetChange((id) => { if (id === node.id) refresh() }), [node.id, refresh])
    // A menu's change: one undo step, then the formula bar repaints.
    const run = useCallback((label: string, change: (id: string) => boolean | number) => {
        commitSheetChange(actionLog, node.id, label, change)
        refresh()
    }, [actionLog, node.id, refresh])
    const ctxMenu = useContextMenuOptional()

    // A short note over the grid (a copy of several ranges that copies only
    // the last), gone after two seconds; its timer goes with the node (#897).
    const [toast, setToast] = useState<string | null>(null)
    const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const showToast = useCallback((message: string) => {
        setToast(message)
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
        toastTimerRef.current = setTimeout(function hideSheetToast() { setToast(null) }, 2000)
    }, [])
    useEffect(() => () => {
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    }, [])
    // Copy or cut. Ranges in the same rows or the same columns copy joined,
    // as Excel's do (the engine); others, and any cut of several, take the
    // last range alone, and say so.
    const copyRanges = useCallback((cut: boolean) => {
        const ranges = selectedRanges(sheetId)
        copySelection(sheetId, cut)
        if (ranges.length > 1 && (cut || !rangesJoin(ranges))) showToast(cut ? "Cut the last range only" : "Copied the last range only")
    }, [sheetId, showToast])

    // The Format part's "…": the app's full colour picker, where the menu
    // was. A release in it is one undo step on the selection.
    const appOverlay = useAppOverlay()
    const ownsPickerRef = useRef(false)
    const menuAtRef = useRef({ x: 0, y: 0 })
    const closePicker = useCallback(() => {
        if (!ownsPickerRef.current) return
        ownsPickerRef.current = false
        appOverlay?.setOverlay(null)
    }, [appOverlay])
    const pickColour = useCallback((kind: "text" | "fill") => {
        const view = magerie.sheet!.view(sheetId)
        if (!appOverlay || !view) return
        const now = magerie.sheet!.cellStyle(sheetId, view.sheet, view.row, view.column)
        const current = kind === "text" ? now?.color ?? null : now?.fill ?? null
        // Every selected range, as one undo step.
        const apply = (value: string) => run(kind === "text" ? "Text colour" : "Fill",
            id => onEachRange(id, ([a, b, c, d]) => magerie.sheet!.setRangeStyle(id, view.sheet, a, b, c, d, kind === "text" ? "font.color" : "fill.color", value)))
        const { left, top } = computeColorPickerPosition({ ...menuAtRef.current, width: 0, height: 0 }, "app-root")
        ownsPickerRef.current = true
        appOverlay.setOverlay(
            <React.Fragment>
                <View
                    testID={`spreadsheet-colour-backdrop-${node.id}`}
                    style={{ position: "absolute", left: -9999, top: -9999, width: 99999, height: 99999 }}
                    onPointerDown={(e: PointerEvent) => { e.stopPropagation(); closePicker() }}
                />
                <ColorPickerPopover left={left} top={top}>
                    <ColorPickerPanel
                        testID={`spreadsheet-colour-picker-${node.id}`}
                        color={current ?? (kind === "text" ? colors.text : "#2E4A62")}
                        isNone={kind === "fill" && current === null}
                        onNone={kind === "fill" ? () => apply("") : undefined}
                        onChangeEnd={apply}
                        onClose={closePicker}
                    />
                </ColorPickerPopover>
            </React.Fragment>,
        )
    }, [appOverlay, sheetId, node.id, run, closePicker, colors.text])
    useEffect(() => () => {
        if (ownsPickerRef.current) {
            ownsPickerRef.current = false
            appOverlay?.setOverlay(null)
        }
    }, [appOverlay])

    // The in-cell editor. The draft rides a ref, so the key that commits it
    // reads what was typed even before that keystroke's render.
    const [edit, setEdit] = useState<CellEdit | null>(null)
    const editRef = useRef<CellEdit | null>(null)
    const draftRef = useRef("")
    const [draft, setDraft] = useState("")
    const startEdit = useCallback((seed?: string) => {
        const view = sheetId ? magerie.sheet!.view(sheetId) : null
        if (!view) return
        // A text cell's rich text shows as markdown (editText).
        const text = seed ?? magerie.sheet!.editText(sheetId, view.sheet, view.row, view.column) ?? ""
        const next = { row: view.row, column: view.column, seed: text }
        editRef.current = next
        draftRef.current = text
        setDraft(text)
        setEdit(next)
    }, [sheetId])
    // Closes the editor; a commit writes the cell (one undo step) and may
    // move on, as Enter and Tab do.
    const endEdit = useCallback((commit: boolean, move?: string) => {
        const open = editRef.current
        if (!open) return
        editRef.current = null
        setEdit(null)
        const view = magerie.sheet!.view(sheetId)
        const sheet = view?.sheet ?? 0
        const text = draftRef.current
        if (commit && text !== (magerie.sheet!.editText(sheetId, sheet, open.row, open.column) ?? "")) {
            commitSheetChange(actionLog, node.id, `Edit ${columnLabel(open.column)}${open.row}`,
                id => magerie.sheet!.setEditText(id, sheet, open.row, open.column, text))
        }
        if (move) magerie.sheet!.navigate(sheetId, move, false, false)
        magerie.setFocusByTestId(gridTestId)
        refresh()
    }, [sheetId, actionLog, node.id, gridTestId, refresh])
    const editing = edit !== null
    // Escape before the editor has focus (between the open and its focus)
    // must not reach the board's cancel (EditableLabel's guard).
    useScope("text", editing)
    useShortcut("Escape", () => endEdit(false), { enabled: editing, suppressInTextInput: false, scope: "text" })

    const handleEditorKey = useCallback((e: { key: string; shiftKey: boolean; altKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; stopPropagation: () => void; preventDefault: () => void }) => {
        // Bold, italic, underline on the selected words: markdown marks.
        const markKey = e.key.toLowerCase()
        if (commandKeyHeld(e) && !e.altKey && !e.shiftKey && (markKey === "b" || markKey === "i" || markKey === "u")) {
            e.stopPropagation()
            e.preventDefault()
            const input = magerie.findElementByTestId(editorTestId) as TextInputElement | null
            if (!input) return
            const sel = input.getSelection()
            const next = toggleMark(input.getText(), sel.start, sel.end, markKey)
            draftRef.current = next.text
            setDraft(next.text)
            input.setText(next.text)
            input.setSelection(next.start, next.end)
            return
        }
        // Option+Enter (Alt+Enter on Windows) breaks the line, as in Excel
        // and Sheets: the field inserts it (newlineOnAltEnter), and nothing
        // else on the board takes the key.
        if (e.key === "Enter" && e.altKey) {
            e.stopPropagation()
            return
        }
        const move = e.key === "Enter" ? (e.shiftKey ? "ArrowUp" : "ArrowDown")
            : e.key === "Tab" ? (e.shiftKey ? "ArrowLeft" : "ArrowRight") : undefined
        if (move === undefined && e.key !== "Escape") return
        e.stopPropagation()
        e.preventDefault()
        endEdit(e.key !== "Escape", move)
    }, [endEdit, editorTestId])

    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        if (!sheetId) return
        const cmd = commandKeyHeld(e)
        const key = e.key.toLowerCase()
        const take = () => {
            e.stopPropagation()
            e.preventDefault()
        }
        // The board's history keys are held off while the grid has focus
        // (text-input flag): run them here, as their keys would.
        if (cmd && (key === "z" || key === "y")) {
            e.stopPropagation()
            e.preventDefault()
            runCommand(key === "y" || e.shiftKey ? CMD.GRAPH_REDO : CMD.GRAPH_UNDO)
            return
        }
        // The board's copy and paste (nodes) are held off too: these are the
        // sheet's, Excel style.
        if (cmd && !e.altKey && (key === "c" || key === "x")) {
            take()
            copyRanges(key === "x")
            return
        }
        // Bold, italic, underline (Cmd+B / I / U) toggle on the selection by
        // the active cell, as in Sheets and Excel: every selected range.
        if (cmd && !e.altKey && !e.shiftKey && (key === "b" || key === "i" || key === "u")) {
            const view = magerie.sheet!.view(sheetId)
            const now = view ? magerie.sheet!.cellStyle(sheetId, view.sheet, view.row, view.column) : null
            if (!view || !now) return
            take()
            const [path, on, label]: [string, boolean, string] = key === "b" ? ["font.b", now.bold, "Bold"]
                : key === "i" ? ["font.i", now.italic, "Italic"] : ["font.u", now.underline, "Underline"]
            commitSheetChange(actionLog, node.id, label, id => onEachRange(id, ([a, b, c, d]) => magerie.sheet!.setRangeStyle(id, view.sheet, a, b, c, d, path, on ? "false" : "true")))
            return
        }
        // Number formats on Sheets' keys: Cmd+Shift+1 number, 4 currency,
        // 5 percent, 0 general (Shift turns the digit into its symbol).
        const formats: Record<string, [string, string]> = {
            "!": ["#,##0.00", "Number format"], "1": ["#,##0.00", "Number format"],
            "$": ["$#,##0.00", "Currency format"], "4": ["$#,##0.00", "Currency format"],
            "%": ["0.00%", "Percent format"], "5": ["0.00%", "Percent format"],
            ")": ["general", "Clear format"], "0": ["general", "Clear format"],
        }
        if (cmd && e.shiftKey && !e.altKey && formats[e.key]) {
            const view = magerie.sheet!.view(sheetId)
            if (!view) return
            take()
            const [code, label] = formats[e.key]
            commitSheetChange(actionLog, node.id, label, id => onEachRange(id, ([a, b, c, d]) => magerie.sheet!.setRangeStyle(id, view.sheet, a, b, c, d, "num_fmt", code)))
            refresh()
            return
        }
        // Fill down (Cmd+D) and right (Cmd+R), Excel's keys: the selection's
        // first row (column) fills the rest; a single row (column) takes the
        // one above (to its left).
        if (cmd && !e.altKey && !e.shiftKey && (key === "d" || key === "r")) {
            const view = magerie.sheet!.view(sheetId)
            if (!view || wholeTracks(view.range)) return
            take()
            const [r0, c0, r1, c1] = view.range
            const down = key === "d"
            const from = down ? (r0 < r1 ? r0 : r0 - 1) : (c0 < c1 ? c0 : c0 - 1)
            if (from < 1) return
            commitSheetChange(actionLog, node.id, down ? "Fill down" : "Fill right", id => down
                ? magerie.sheet!.fill(id, view.sheet, from, c0, from, c1, "down", r1)
                : magerie.sheet!.fill(id, view.sheet, r0, from, r1, from, "right", c1))
            refresh()
            return
        }
        // Excel's insert (Cmd+Shift+=) and delete (Cmd+-) of whole selected
        // rows or columns.
        if (cmd && !e.altKey && (e.key === "+" || e.key === "=" || e.key === "-")) {
            const view = magerie.sheet!.view(sheetId)
            const axis = view ? wholeTracks(view.range) : null
            const inserting = e.key !== "-"
            if (!view || !axis || (inserting && !e.shiftKey && e.key !== "+")) return
            take()
            const [r0, c0, r1, c1] = view.range
            const [at, count] = axis === "column" ? [c0, c1 - c0 + 1] : [r0, r1 - r0 + 1]
            const label = `${inserting ? "Insert" : "Delete"} ${axis === "column" ? "columns" : "rows"}`
            commitSheetChange(actionLog, node.id, label, id => inserting
                ? magerie.sheet!.insert(id, view.sheet, axis, at, count) > 0
                : magerie.sheet!.delete(id, view.sheet, axis, at, count) > 0)
            refresh()
            return
        }
        if (cmd && !e.altKey && key === "v") {
            take()
            commitSheetChange(actionLog, node.id, "Paste", id => pasteIntoSheet(id))
            refresh()
            return
        }
        if (NAV_KEYS.has(e.key)) {
            if (magerie.sheet!.navigate(sheetId, e.key, e.shiftKey, cmd)) {
                take()
                refresh()
            }
            return
        }
        if (cmd || e.altKey) return
        if (e.key === "Tab") {
            take()
            magerie.sheet!.navigate(sheetId, e.shiftKey ? "ArrowLeft" : "ArrowRight", false, false)
            refresh()
        } else if (e.key === "Enter" || e.key === "F2") {
            take()
            startEdit()
        } else if (e.key === "Delete" || e.key === "Backspace") {
            take()
            const view = magerie.sheet!.view(sheetId)
            if (!view) return
            commitSheetChange(actionLog, node.id, "Clear cells", id => onEachRange(id, ([a, b, c, d]) => magerie.sheet!.clearRange(id, view.sheet, a, b, c, d)))
            refresh()
        } else if ([...e.key].length === 1) {
            // A character replaces the cell, as Sheets and Excel do.
            take()
            startEdit(e.key)
        }
    }, [sheetId, runCommand, refresh, startEdit, actionLog, node.id, copyRanges])

    // Press selects a cell (Shift extends), a header its row or column, the
    // corner the sheet; a drag extends the selection.
    const draggingRef = useRef(false)
    const lastPressRef = useRef<{ at: PressTime | null; row: number; column: number }>({ at: null, row: 0, column: 0 })

    // A header press on a track's edge resizes it: a guide follows the
    // pointer and the release commits one step.
    const edgeAt = useCallback((x: number, y: number): TrackEdge | null => {
        const grid = gridRef.current
        const view = sheetId ? magerie.sheet!.view(sheetId) : null
        if (!grid || !view) return null
        const hit = grid.hitAt(x, y)
        if (!hit || (hit.area !== "columnHeader" && hit.area !== "rowHeader")) return null
        const axis: Axis = hit.area === "columnHeader" ? "column" : "row"
        // A row and a column that are on screen, to measure tracks against.
        const row = view.frozenRows > 0 ? 1 : view.topRow
        const column = view.frozenColumns > 0 ? 1 : view.leftColumn
        const index = axis === "column" ? hit.column : hit.row
        const rectOf = (i: number) => axis === "column" ? grid.cellRect(row, i) : grid.cellRect(i, column)
        const near = (r: { x: number; y: number; width: number; height: number }) =>
            axis === "column" ? { start: r.x, end: r.x + r.width, p: x } : { start: r.y, end: r.y + r.height, p: y }
        const own = rectOf(index)
        if (!own) return null
        const t = near(own)
        if (Math.abs(t.p - t.end) <= EDGE_GRAB) return { axis, index, origin: t.start }
        // The near edge is the previous track's far edge.
        const before = index > 1 ? rectOf(index - 1) : null
        if (before && Math.abs(t.p - t.start) <= EDGE_GRAB) return { axis, index: index - 1, origin: near(before).start }
        return null
    }, [sheetId])
    const resizeRef = useRef<(TrackEdge & { size: number }) | null>(null)
    const [guide, setGuide] = useState<{ axis: Axis; at: number } | null>(null)
    const [hoverEdge, setHoverEdge] = useState<Axis | null>(null)
    const commitResize = useCallback(() => {
        const r = resizeRef.current
        resizeRef.current = null
        setGuide(null)
        const view = r && sheetId ? magerie.sheet!.view(sheetId) : null
        if (!r || !view) return
        // A drag on one of several selected whole tracks sizes them all.
        const [r0, c0, r1, c1] = view.range
        const [lo, hi] = r.axis === "column" ? [c0, c1] : [r0, r1]
        const all = wholeTracks(view.range) === r.axis && r.index >= lo && r.index <= hi
        const [start, end] = all ? [lo, hi] : [r.index, r.index]
        commitSheetChange(actionLog, node.id, r.axis === "column" ? "Resize column" : "Resize row",
            id => magerie.sheet!.resize(id, view.sheet, r.axis, start, end, Math.round(r.size)))
    }, [sheetId, actionLog, node.id])

    // The fill handle on the selection's corner: a drag down or right fills
    // to the cell under the pointer, previewed by an outline.
    const fillRef = useRef<{ range: number[]; sheet: number; direction: "down" | "right"; to: number } | null>(null)
    const [fillPreview, setFillPreview] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
    const onFillHandle = useCallback((x: number, y: number): boolean => {
        const grid = gridRef.current
        const view = sheetId ? magerie.sheet!.view(sheetId) : null
        if (!grid || !view || wholeTracks(view.range) || selectedRanges(sheetId).length > 1) return false
        const end = grid.cellRect(view.range[2], view.range[3])
        if (!end) return false
        return Math.abs(x - (end.x + end.width)) <= EDGE_GRAB + 2 && Math.abs(y - (end.y + end.height)) <= EDGE_GRAB + 2
    }, [sheetId])
    const trackFill = useCallback((x: number, y: number) => {
        const grid = gridRef.current
        const fill = fillRef.current
        if (!grid || !fill) return
        const hit = grid.hitAt(x, y)
        if (!hit || hit.area !== "cell") return
        const [r0, c0, r1, c1] = fill.range
        // The way the pointer has gone further, past the selection.
        const down = hit.row - r1 >= hit.column - c1
        fill.direction = down ? "down" : "right"
        fill.to = down ? Math.max(r1, hit.row) : Math.max(c1, hit.column)
        const first = grid.cellRect(r0, c0)
        const last = down ? grid.cellRect(fill.to, c1) : grid.cellRect(r1, fill.to)
        if (first && last) {
            setFillPreview({ x: first.x, y: first.y, width: last.x + last.width - first.x, height: last.y + last.height - first.y })
        }
    }, [])
    const commitFill = useCallback(() => {
        const fill = fillRef.current
        fillRef.current = null
        setFillPreview(null)
        if (!fill) return
        const [r0, c0, r1, c1] = fill.range
        if (fill.to <= (fill.direction === "down" ? r1 : c1)) return
        commitSheetChange(actionLog, node.id, "Fill", id => magerie.sheet!.fill(id, fill.sheet, r0, c0, r1, c1, fill.direction, fill.to))
        // The filled cells end up selected, as in Sheets.
        magerie.sheet!.selectRange(sheetId, r0, c0, fill.direction === "down" ? fill.to : r1, fill.direction === "right" ? fill.to : c1)
    }, [sheetId, actionLog, node.id])
    // A point in the grid's own space (localPointer).
    /** `press`: when the press happened (pressTime), or null for a drag's move. */
    const selectAtPoint = useCallback((p: { x: number; y: number }, extend: boolean, press: PressTime | null): void => {
        const grid = gridRef.current
        if (!grid || !sheetId) return
        const hit = grid.hitAt(p.x, p.y)
        if (!hit || hit.area === "none") return
        const sheet = magerie.sheet!
        if (hit.area === "cell") {
            if (extend) sheet.selectTo(sheetId, hit.row, hit.column)
            else sheet.selectCell(sheetId, hit.row, hit.column)
            if (!press) return
            // A second press on the same cell soon after edits it (on a
            // merged cell, anywhere in it: the cell selected is its top-left).
            const active = sheet.view(sheetId)
            const at = active && !extend ? { row: active.row, column: active.column } : { row: hit.row, column: hit.column }
            const last = lastPressRef.current
            const again = !extend && isDoublePress(last.at, press, DOUBLE_PRESS_MS) && last.row === at.row && last.column === at.column
            lastPressRef.current = again ? { at: null, row: 0, column: 0 } : { at: press, ...at }
            if (again) startEdit()
        } else if (hit.area === "rowHeader") {
            if (extend) sheet.selectTo(sheetId, hit.row, LAST_COLUMN)
            else sheet.selectRange(sheetId, hit.row, 1, hit.row, LAST_COLUMN)
        } else if (hit.area === "columnHeader") {
            if (extend) sheet.selectTo(sheetId, LAST_ROW, hit.column)
            else sheet.selectRange(sheetId, 1, hit.column, LAST_ROW, hit.column)
        } else if (!extend) {
            const view = sheet.view(sheetId)
            sheet.selectRange(sheetId, view?.topRow ?? 1, view?.leftColumn ?? 1, LAST_ROW, LAST_COLUMN)
        }
    }, [sheetId, startEdit])
    // Adds what a Cmd/Ctrl+press hit to the selection: a cell, a row or a
    // column. The rest of the selection stays.
    const addAt = useCallback((p: { x: number; y: number }): void => {
        const grid = gridRef.current
        const hit = grid && sheetId ? grid.hitAt(p.x, p.y) : null
        if (!hit) return
        const sheet = magerie.sheet!
        if (hit.area === "cell") sheet.addRange(sheetId, hit.row, hit.column, hit.row, hit.column)
        else if (hit.area === "rowHeader") sheet.addRange(sheetId, hit.row, 1, hit.row, LAST_COLUMN)
        else if (hit.area === "columnHeader") sheet.addRange(sheetId, 1, hit.column, LAST_ROW, hit.column)
        lastPressRef.current = { at: null, row: 0, column: 0 }
    }, [sheetId])
    const selectAt = useCallback((e: PointerEvent, extend: boolean, press: boolean): void => {
        const grid = gridRef.current
        if (grid) selectAtPoint(localPointer(e, grid), extend, press ? pressTime(e) : null)
    }, [selectAtPoint])

    // Edge auto-scroll, as every spreadsheet: while a selection or fill drag
    // is held past the cells, a timer scrolls the sheet toward the pointer
    // (faster the farther past) and the drag follows to the edge cell. A drag
    // that began on a row header scrolls rows only, one on a column header
    // columns only. The timer runs only while the pointer is past an edge.
    const edgeRef = useRef<{ x: number; y: number; area: string; timer: ReturnType<typeof setInterval> | null; at: number }>(
        { x: 0, y: 0, area: "cell", timer: null, at: 0 })
    // The cells' box in the grid's space: past the headers, up to the far edge.
    const cellBox = useCallback(() => {
        const grid = gridRef.current
        const header = grid?.getHeaderSize()
        if (!grid || !header) return null
        const r = grid.getScreenRect()
        const far = grid.convertPointFromScreen(r.x + r.width, r.y + r.height)
        return { left: header.width, top: header.height, right: far.x, bottom: far.y }
    }, [])
    const edgeVelocity = useCallback((): { vx: number; vy: number } => {
        const box = cellBox()
        const e = edgeRef.current
        if (!box) return { vx: 0, vy: 0 }
        const speed = (d: number) => Math.min(EDGE_SCROLL_MAX, EDGE_SCROLL_BASE + d * EDGE_SCROLL_RATE)
        const along = (at: number, lo: number, hi: number) => at > hi ? speed(at - hi) : at < lo ? -speed(lo - at) : 0
        return {
            vx: e.area === "rowHeader" ? 0 : along(e.x, box.left, box.right),
            vy: e.area === "columnHeader" ? 0 : along(e.y, box.top, box.bottom),
        }
    }, [cellBox])
    const stopEdgeScroll = useCallback(() => {
        const e = edgeRef.current
        if (e.timer !== null) clearInterval(e.timer)
        e.timer = null
    }, [])
    // The drag at the pointer, held to the cells (or to its header).
    const followEdge = useCallback(() => {
        const box = cellBox()
        const e = edgeRef.current
        if (!box) return
        const clamp = (at: number, lo: number, hi: number) => Math.max(lo + 1, Math.min(hi - 1, at))
        const x = e.area === "rowHeader" ? box.left / 2 : clamp(e.x, box.left, box.right)
        const y = e.area === "columnHeader" ? box.top / 2 : clamp(e.y, box.top, box.bottom)
        if (fillRef.current) trackFill(x, y)
        else if (draggingRef.current) selectAtPoint({ x, y }, true, null)
    }, [cellBox, trackFill, selectAtPoint])
    const edgeScroll = useCallback((p: { x: number; y: number }) => {
        const e = edgeRef.current
        e.x = p.x
        e.y = p.y
        const { vx, vy } = edgeVelocity()
        if (vx === 0 && vy === 0) {
            stopEdgeScroll()
            return
        }
        if (e.timer !== null) return
        e.at = boardNow()
        e.timer = setInterval(() => {
            const now = boardNow()
            const dt = Math.min(0.1, (now - e.at) / 1000)
            e.at = now
            const v = edgeVelocity()
            if (!sheetId || (v.vx === 0 && v.vy === 0) || (!draggingRef.current && !fillRef.current)) {
                stopEdgeScroll()
                return
            }
            if (magerie.sheet!.scrollBy(sheetId, v.vx * dt, v.vy * dt)) followEdge()
        }, EDGE_SCROLL_TICK_MS)
    }, [sheetId, edgeVelocity, stopEdgeScroll, followEdge])
    useEffect(() => stopEdgeScroll, [stopEdgeScroll])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        // A press elsewhere commits an open edit first, as a click away does.
        endEdit(true)
        if (isContextClick(e)) {
            // As Sheets: a right-click outside the selection selects what it
            // hit first, then the menu acts on the selection.
            const grid = gridRef.current
            const p = grid ? localPointer(e, grid) : null
            const hit = p && grid ? grid.hitAt(p.x, p.y) : null
            const view = magerie.sheet!.view(sheetId)
            const row = hit?.area === "columnHeader" ? 1 : hit?.row ?? 0
            const column = hit?.area === "rowHeader" ? 1 : hit?.column ?? 0
            const header = hit?.area === "rowHeader" || hit?.area === "columnHeader"
            const keep = view && selectedRanges(sheetId).some(r => inRange(r, row, column) && (!header || wholeTracks(r) === (hit?.area === "rowHeader" ? "row" : "column")))
            if (!keep) selectAt(e, false, false)
            magerie.setFocusByTestId(gridTestId)
            refresh()
            menuAtRef.current = { x: e.x, y: e.y }
            ctxMenu?.openContextMenu([...sheetFormatMenuItems(sheetId, run, pickColour), ...sheetMenuItems(sheetId, run, copyRanges)], { x: e.x, y: e.y })
            return
        }
        e.currentTarget.setPointerCapture()
        const grid = gridRef.current
        const p = grid ? localPointer(e, grid) : null
        const edge = p ? edgeAt(p.x, p.y) : null
        const view = sheetId ? magerie.sheet!.view(sheetId) : null
        if (p && view && onFillHandle(p.x, p.y)) {
            fillRef.current = { range: [...view.range], sheet: view.sheet, direction: "down", to: view.range[2] }
        } else if (edge && p) {
            const at = edge.axis === "column" ? p.x : p.y
            resizeRef.current = { ...edge, size: Math.max(MIN_TRACK, at - edge.origin) }
            setGuide({ axis: edge.axis, at })
        } else if (commandKeyHeld(e) && !e.shiftKey && p) {
            // Cmd (Ctrl on Windows) + press adds a range, as in Sheets and
            // Excel; a drag from it grows the new one.
            draggingRef.current = true
            addAt(p)
        } else {
            draggingRef.current = true
            selectAt(e, e.shiftKey, true)
        }
        // What the drag began on: a header drag scrolls its own axis only.
        edgeRef.current.area = p && grid ? grid.hitAt(p.x, p.y)?.area ?? "cell" : "cell"
        if (editRef.current === null) magerie.setFocusByTestId(gridTestId)
    }, [selectAt, addAt, gridTestId, endEdit, edgeAt, onFillHandle, sheetId, refresh, ctxMenu, run, pickColour, copyRanges])
    const handlePointerMove = useCallback((e: PointerEvent) => {
        const grid = gridRef.current
        const resizing = resizeRef.current
        if (resizing && grid) {
            const p = localPointer(e, grid)
            const at = Math.max(resizing.origin + MIN_TRACK, resizing.axis === "column" ? p.x : p.y)
            resizing.size = at - resizing.origin
            setGuide({ axis: resizing.axis, at })
            return
        }
        if (fillRef.current && grid) {
            const p = localPointer(e, grid)
            trackFill(p.x, p.y)
            edgeScroll(p)
            return
        }
        if (draggingRef.current && grid) {
            const p = localPointer(e, grid)
            edgeScroll(p)
            // Past an edge the drag holds the edge cell (followEdge);
            // inside, the cell under the pointer.
            if (edgeRef.current.timer !== null) followEdge()
            else selectAtPoint(p, true, null)
            return
        }
        // Hover: the resize cursor over a header edge.
        const p = grid ? localPointer(e, grid) : null
        const axis = p ? edgeAt(p.x, p.y)?.axis ?? null : null
        setHoverEdge(prev => prev === axis ? prev : axis)
    }, [edgeAt, trackFill, edgeScroll, followEdge, selectAtPoint])
    const handlePointerUp = useCallback((e: PointerEvent) => {
        draggingRef.current = false
        stopEdgeScroll()
        e.currentTarget.releasePointerCapture()
        if (resizeRef.current) commitResize()
        if (fillRef.current) commitFill()
        refresh()
    }, [refresh, commitResize, commitFill, stopEdgeScroll])
    const handleLostCapture = useCallback(() => {
        draggingRef.current = false
        stopEdgeScroll()
        resizeRef.current = null
        setGuide(null)
        fillRef.current = null
        setFillPreview(null)
    }, [stopEdgeScroll])

    // A scroll moves the sheet by the points it brings, part rows and
    // columns included (Numbers, Excel on the Mac), with the trackpad's own
    // momentum; the frozen panes stay put. Its sign is every scroll's in the
    // app: a negative delta brings what is below or to the right into view
    // (ScrollView's). A wheel's notch moves WHEEL_NOTCH_POINTS.
    const handleScroll = useCallback((e: ScrollEvent) => {
        if (!sheetId) return false
        const k = e.wheel ? WHEEL_NOTCH_POINTS / (isWindowsPlatform() ? 40 : 10) : 1
        if (!magerie.sheet!.scrollBy(sheetId, -e.deltaX * k, -e.deltaY * k)) return
        // An open editor sits over its cell: it closes rather than float.
        endEdit(true)
    }, [sheetId, endEdit])

    const showSheet = useCallback((sheet: number) => {
        endEdit(true)
        magerie.sheet!.selectSheet(sheetId, sheet)
        magerie.setFocusByTestId(gridTestId)
        refresh()
    }, [sheetId, gridTestId, endEdit, refresh])
    const addSheet = useCallback(() => {
        endEdit(true)
        const added = commitSheetChange(actionLog, node.id, "New sheet", id => magerie.sheet!.newSheet(id))
        if (added) magerie.sheet!.selectSheet(sheetId, magerie.sheet!.sheetNames(sheetId).length - 1)
        magerie.setFocusByTestId(gridTestId)
        refresh()
    }, [sheetId, gridTestId, actionLog, node.id, endEdit, refresh])
    const renameSheet = useCallback((sheet: number, name: string) => {
        commitSheetChange(actionLog, node.id, "Rename sheet", id => magerie.sheet!.renameSheet(id, sheet, name))
        refresh()
    }, [actionLog, node.id, refresh])
    // The tab menu's Rename opens that tab's label for editing.
    const [renameTab, setRenameTab] = useState<{ sheet: number; trigger: number } | null>(null)
    const openTabMenu = useCallback((sheet: number, x: number, y: number) => {
        endEdit(true)
        const rename = () => setRenameTab(r => ({ sheet, trigger: (r?.trigger ?? 0) + 1 }))
        ctxMenu?.openContextMenu(tabMenuItems(sheetId, sheet, rename, run), { x, y })
    }, [sheetId, ctxMenu, run, endEdit])

    const minSize = useMemo(() => calculateNodeMinSize(node.type), [node.type])
    const { isResizing, currentWidth: resizeWidth, currentHeight: resizeHeight, handlers: resizeHandlers } = useResize({
        initialX: node.x,
        initialY: node.y,
        initialWidth: nodeWidth,
        initialHeight: nodeHeight,
        getScale,
        minWidth: minSize.width,
        minHeight: minSize.height,
        onResize: (_x, _y, width, height) => onResize?.(node.id, width, height),
        onResizeEnd: (_x, _y, width, height) => onResizeEnd?.(node.id, width, height),
    })
    const effectiveWidth = isResizing ? resizeWidth : nodeWidth
    const effectiveHeight = isResizing ? resizeHeight : nodeHeight
    // The grid owns the pointer only while the node is selected, and never
    // under a paint tool (#912: no press handler where a press would paint).
    const live = isSelected && !bodyStandsDown

    // The formula bar: the active cell's address and what was typed in it
    // (the draft while editing).
    const view = sheetId ? magerie.sheet!.view(sheetId) : null
    const address = view ? `${columnLabel(view.column)}${view.row}` : ""
    const barText = editing ? draft : (view ? magerie.sheet!.editText(sheetId, view.sheet, view.row, view.column) ?? "" : "")
    const barHeight = sizing.controlHeight
    // The editor sits over its cell, in the grid's space shifted by the
    // grid's place in the node.
    const inset = ng.nodeBorderWidthSelected
    const cell = edit ? gridRef.current?.cellRect(edit.row, edit.column) ?? null : null
    // The editor's lines where the cell draws them.
    const lines = edit ? editorLines(gridRef.current, edit.row, edit.column, draft) : { height: 0, margin: EDITOR_BOX_PADDING, shift: 0 }
    // The selected cell's links, as chips under it that open them (as
    // Sheets does; Cmd/Ctrl+click stays the selection's).
    const links = live && !edit && view ? magerie.sheet!.cellLinks(sheetId, view.sheet, view.row, view.column) : []
    const linkCell = links.length > 0 && view ? gridRef.current?.cellRect(view.row, view.column) ?? null : null
    const sheetNames = sheetId ? magerie.sheet!.sheetNames(sheetId) : []

    return (
        <View
            style={{ position: "absolute", left: node.x, top: node.y, width: effectiveWidth, height: effectiveHeight }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={nodeTestId}
                style={{
                    // Explicit dims: handleNodeResize sets them on this testID mid-drag.
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: effectiveWidth,
                    height: effectiveHeight,
                    backgroundColor: colors.background,
                    borderWidth: isSelected ? ng.nodeBorderWidthSelected : (isHidden ? 1 : ng.nodeBorderWidth),
                    borderColor: isSelected ? colors.nodeSelected : (isHidden ? colors.textSecondary : colors.nodeBorder),
                    borderStyle: isHidden && !isSelected ? "dashed" : undefined,
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    // The border never insets children (#485): keep the grid inside it.
                    padding: ng.nodeBorderWidthSelected,
                    overflow: "hidden",
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
            >
                <View
                    testID={`spreadsheet-bar-${node.id}`}
                    style={{ height: barHeight, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, backgroundColor: colors.surface }}
                >
                    <Text testID={`spreadsheet-address-${node.id}`} style={{ width: 48, color: colors.textSecondary, fontSize: typo.fontSizeSm }}>
                        {address}
                    </Text>
                    <Text testID={`spreadsheet-content-${node.id}`} numberOfLines={1} style={{ flex: 1, color: colors.text, fontSize: typo.fontSizeBase }}>
                        {/* One line: a line break shows as its key's mark. */}
                        {barText.replace(/\n/g, " ↵ ")}
                    </Text>
                </View>
                <View style={{ height: 1, backgroundColor: colors.border }} />
                <View
                    style={{ flex: 1, cursor: guide ? (guide.axis === "column" ? "col-resize" : "row-resize")
                        : hoverEdge === "column" ? "col-resize" : hoverEdge === "row" ? "row-resize" : undefined }}
                    osTextScaleExempt
                >
                    <SpreadsheetGrid
                        ref={(el: SpreadsheetElement | null) => { gridRef.current = el }}
                        sheetId={sheetId}
                        fontSize={fontSize}
                        testID={gridTestId}
                        focusable
                        onFocus={focusGained}
                        onBlur={focusLost}
                        onKeyDown={handleKeyDown}
                        onPointerDown={live ? handlePointerDown : undefined}
                        onPointerMove={live ? handlePointerMove : undefined}
                        onPointerUp={live ? handlePointerUp : undefined}
                        onLostPointerCapture={live ? handleLostCapture : undefined}
                        onScroll={live ? handleScroll : undefined}
                        style={{ flex: 1, pointerEvents: live ? "auto" : "none" }}
                    />
                    {fillPreview && (
                        <View
                            testID={`spreadsheet-fill-preview-${node.id}`}
                            style={{
                                position: "absolute",
                                pointerEvents: "none",
                                left: fillPreview.x,
                                top: fillPreview.y,
                                width: fillPreview.width,
                                height: fillPreview.height,
                                borderWidth: 1,
                                borderColor: colors.accent,
                                borderStyle: "dashed",
                            }}
                        />
                    )}
                    {guide && (
                        <View
                            testID={`spreadsheet-resize-guide-${node.id}`}
                            style={{
                                position: "absolute",
                                pointerEvents: "none",
                                backgroundColor: colors.accent,
                                ...(guide.axis === "column"
                                    ? { left: guide.at, top: 0, bottom: 0, width: 1 }
                                    : { top: guide.at, left: 0, right: 0, height: 1 }),
                            }}
                        />
                    )}
                </View>
                <SheetTabs
                    nodeId={node.id}
                    names={sheetNames}
                    active={view?.sheet ?? 0}
                    interactive={live}
                    onShow={showSheet}
                    onAdd={addSheet}
                    onRename={renameSheet}
                    onMenu={openTabMenu}
                    renameRequest={renameTab}
                />
                <StaleDot testID={`node-stale-dot-${node.id}`} />
            </View>

            {toast && (
                // In the bar above the grid, on the right: over no cell.
                <View style={{ position: "absolute", right: inset + 8, top: inset, height: barHeight, justifyContent: "center", pointerEvents: "none" }}>
                    <View /* eslint-disable-line magerie/no-hand-built-pill -- transient toast, not a key pill */ style={{ backgroundColor: colors.background, borderRadius: 4, borderWidth: 1, borderColor: colors.border, paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}>
                        <Text testID={`spreadsheet-toast-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: colors.text }}>{toast}</Text>
                    </View>
                </View>
            )}

            {linkCell && (
                <View
                    testID={`spreadsheet-links-${node.id}`}
                    style={{ position: "absolute", left: inset + linkCell.x, top: inset + barHeight + 1 + linkCell.y + linkCell.height + 4, gap: 4, alignItems: "flex-start" }}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                    osTextScaleExempt
                >
                    {links.map((link, i) => (
                        <Button
                            key={`${i}:${link.url}`}
                            testID={`spreadsheet-link-${node.id}-${i}`}
                            label={linkLabel(link.url)}
                            icon="ui-link"
                            variant="solid"
                            size="sm"
                            onPress={() => magerie.shell.openUrl(link.url)}
                        />
                    ))}
                </View>
            )}

            {edit && (
                // Stops the pointer after the field's own handling, so a press
                // in it neither drags the node nor reaches the grid.
                <View
                    testID={`spreadsheet-editor-box-${node.id}`}
                    style={{
                        position: "absolute",
                        left: inset + (cell?.x ?? 0),
                        top: inset + barHeight + 1 + (cell?.y ?? 0),
                        width: Math.max(cell?.width ?? 120, 120),
                        // Grows a line at a time as the text gains lines.
                        height: Math.max(cell?.height ?? 24, lines.height),
                        // The active cell's accent edge, around the field; the
                        // border never insets children (#485), so the padding
                        // does; above, it also moves the lines down as the cell's
                        // alignment does.
                        backgroundColor: colors.background,
                        borderWidth: 2,
                        borderColor: colors.accent,
                        padding: EDITOR_BOX_PADDING,
                        paddingTop: EDITOR_BOX_PADDING + lines.shift,
                    }}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                    onPointerMove={(e: PointerEvent) => e.stopPropagation()}
                    onPointerUp={(e: PointerEvent) => e.stopPropagation()}
                    osTextScaleExempt
                >
                    <TextInput
                        key={`${edit.row}:${edit.column}`}
                        testID={editorTestId}
                        value={draft}
                        multiline
                        newlineOnAltEnter
                        autoFocus
                        onChangeText={(text: string) => {
                            draftRef.current = text
                            setDraft(text)
                        }}
                        onKeyDown={handleEditorKey}
                        onBlur={() => endEdit(true)}
                        // Read on focus only: the cursor goes after what is there.
                        selection={{ start: edit.seed.length, end: edit.seed.length }}
                        style={{
                            flex: 1,
                            fontSize,
                            color: colors.text,
                            backgroundColor: colors.background,
                            paddingHorizontal: 1,
                            // The first line where the cell draws it.
                            paddingVertical: lines.margin - EDITOR_BOX_PADDING,
                            // The box draws the accent edge; the field's own
                            // would show as a line inside it.
                            focusedBorderColor: colors.background,
                        }}
                    />
                </View>
            )}

            <View style={{ position: "absolute", left: 0, top: effectiveHeight, width: effectiveWidth, pointerEvents: "box-none" }}>
                <NodeTitlePill
                    nodeId={node.id}
                    nodeType={node.type}
                    label={node.label}
                    dragHandlers={dragHandlers}
                    onRename={onRename}
                    editTrigger={renameTrigger}
                    onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                />
            </View>

            {isSelected && onResize && (
                <View
                    testID={`resize-handle-${node.id}`}
                    style={{
                        position: "absolute",
                        right: ng.nodeBorderWidthSelected,
                        bottom: ng.nodeBorderWidthSelected,
                        width: RESIZE_HANDLE_SIZE,
                        height: RESIZE_HANDLE_SIZE,
                        backgroundColor: colors.nodeSelected,
                    }}
                    onPointerDown={resizeHandlers.onPointerDown}
                    onPointerMove={resizeHandlers.onPointerMove}
                    onPointerUp={resizeHandlers.onPointerUp}
                    onLostPointerCapture={resizeHandlers.onLostPointerCapture}
                />
            )}
        </View>
    )
})

export function SpreadsheetBody({ node, ctx, isSelected, takesKeys, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    return (
        <SpreadsheetNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isSoleSelected={takesKeys}
            isDragging={isDragging}
            isHidden={isHidden}
            chrome={chrome}
            actionLog={ctx.actionLog}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
