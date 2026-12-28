// A Spreadsheet edit as one undo step (#1088). The workbook keeps its own
// history (IronCalc's diffs); each change made through here appends one
// ActionLog action in the node's scope whose revert is the workbook's undo
// and whose redo is its redo, so the two histories move together (the
// rule NativeStrokeSession follows: only an action calls the
// engine's undo or redo). The action finds the workbook by node id when it
// runs, so it outlives the board mount that made it (#823).

import type { ActionLog } from "../actions"
import { noteSheetChanged, peekSheetForNode } from "../sheet"

let nextSheetActionId = 1

/** Runs `change` on the node's workbook and, if it changed it, records one
 *  undo step. A change returns true (one engine step) or the count of engine
 *  steps it made (a paste and the column widths it set), which the one
 *  action undoes and redoes together. False when the node has no workbook
 *  or the change failed. */
export function commitSheetChange(
    log: ActionLog | undefined,
    nodeId: string,
    label: string,
    change: (sheetId: string) => boolean | number,
): boolean {
    const sheetId = peekSheetForNode(nodeId)
    if (sheetId === undefined) return false
    const made = change(sheetId)
    const steps = made === true ? 1 : made === false ? 0 : Math.max(0, Math.floor(made))
    if (steps === 0) return false
    const repeat = (step: (id: string) => boolean): boolean => {
        const id = peekSheetForNode(nodeId)
        if (id === undefined) return false
        let ok = true
        for (let i = 0; i < steps; i++) ok = step(id) && ok
        noteSheetChanged(nodeId)
        return ok
    }
    log?.append({
        id: `sheet-${Date.now()}-${nextSheetActionId++}`,
        scope: `node:${nodeId}`,
        kind: "sheet-edit",
        label,
        timestamp: Date.now(),
        apply: () => repeat(id => magerie.sheet!.redo(id)),
        revert: () => repeat(id => magerie.sheet!.undo(id)),
    })
    noteSheetChanged(nodeId)
    return true
}
