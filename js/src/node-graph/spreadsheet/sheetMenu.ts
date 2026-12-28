// The grid's and the sheet tabs' context menus (#1088 phase 2), as in
// Sheets and Excel: a right-click on cells or headers offers cut, copy and
// paste, inserting and deleting the selection's rows or columns, and clearing
// it; one on a tab offers renaming and deleting the sheet. Each change is one
// undo step, through the node's `run`.

import type { MenuItemOrSeparator } from "../../components"
import { pasteIntoSheet } from "./sheetPaste"
import { LAST_COLUMN, LAST_ROW, columnLabel, onEachRange, wholeTracks, type Axis } from "./sheetRange"

/** Records one engine change as an undo step and repaints. */
/** Runs a change as one undo step (commitSheetChange): true, or the count of
 *  engine steps it made, when it changed the workbook. */
export type SheetRun = (label: string, change: (sheetId: string) => boolean | number) => void

function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`
}

function span(axis: Axis, first: number, last: number): string {
    const name = (i: number) => axis === "column" ? columnLabel(i) : String(i)
    const noun = axis === "column" ? "column" : "row"
    return first === last ? `${noun} ${name(first)}` : `${noun}s ${name(first)}–${name(last)}`
}

/** The menu for the selection (the caller selects what a press outside it
 *  hit first). */
export function sheetMenuItems(sheetId: string, run: SheetRun, copy: (cut: boolean) => void): MenuItemOrSeparator[] {
    const view = magerie.sheet?.view(sheetId)
    if (!view) return []
    const sheet = view.sheet
    const [r0, c0, r1, c1] = view.range
    const whole = wholeTracks(view.range)
    const everything = r0 === 1 && r1 === LAST_ROW && c0 === 1 && c1 === LAST_COLUMN
    const items: MenuItemOrSeparator[] = [
        { label: "Cut", shortcut: "Cmd+X", onSelect: () => copy(true) },
        { label: "Copy", shortcut: "Cmd+C", onSelect: () => copy(false) },
        { label: "Paste", shortcut: "Cmd+V", onSelect: () => run("Paste", id => pasteIntoSheet(id)) },
    ]
    const tracks: MenuItemOrSeparator[] = []
    const insert = (axis: Axis, at: number, count: number, label: string) => tracks.push({
        label,
        onSelect: () => run(`Insert ${axis}s`, id => magerie.sheet!.insert(id, sheet, axis, at, count) > 0),
    })
    const remove = (axis: Axis, first: number, last: number) => tracks.push({
        label: `Delete ${span(axis, first, last)}`,
        onSelect: () => run(`Delete ${axis}s`, id => magerie.sheet!.delete(id, sheet, axis, first, last - first + 1) > 0),
    })
    if (!everything) {
        const rows = r1 - r0 + 1
        const columns = c1 - c0 + 1
        if (whole !== "column") {
            insert("row", r0, rows, `Insert ${plural(rows, "row")} above`)
            insert("row", r1 + 1, rows, `Insert ${plural(rows, "row")} below`)
        }
        if (whole !== "row") {
            insert("column", c0, columns, `Insert ${plural(columns, "column")} left`)
            insert("column", c1 + 1, columns, `Insert ${plural(columns, "column")} right`)
        }
        if (whole !== "column") remove("row", r0, r1)
        if (whole !== "row") remove("column", c0, c1)
    }
    if (tracks.length > 0) items.push({ separator: true }, ...tracks)
    items.push(
        { separator: true },
        // Every selected range (Cmd/Ctrl+click adds them).
        { label: "Clear contents", shortcut: "Delete", onSelect: () => run("Clear cells", id => onEachRange(id, ([a, b, c, d]) => magerie.sheet!.clearRange(id, sheet, a, b, c, d))) },
    )
    return items
}

/** The menu for a sheet tab: rename (the tab's label opens for editing) and
 *  delete (never the last sheet). */
export function tabMenuItems(sheetId: string, index: number, rename: () => void, run: SheetRun): MenuItemOrSeparator[] {
    const count = magerie.sheet?.sheetNames(sheetId).length ?? 0
    return [
        { label: "Rename", onSelect: rename },
        { label: "Delete sheet", disabled: count < 2, onSelect: () => run("Delete sheet", id => magerie.sheet!.deleteSheet(id, index)) },
    ]
}
