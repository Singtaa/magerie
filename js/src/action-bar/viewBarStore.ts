// An editor's Action Bar state (Action Bar 2, docs/design/action-bar-2.md
// section 3): one bar per kind of editor per document, kept in
// `workspace.viewBars[view]`. Each edit is one `action-bar-slot` undo step on
// the log the editor shares with the board, as a board slot edit is. No UI.

import type { ActionBarData, ActionBarSlot, ViewBarStore, ViewBarStoreOptions } from "./types"
import { ACTION_BAR_SLOT_COUNT, viewActionBar, withViewActionBar } from "./slots"
import type { ActionLog } from "../actions"

let nextViewBarActionId = 1

export function createViewBarStore(options: ViewBarStoreOptions): ViewBarStore {
    const { view, getWorkspace, setWorkspace } = options
    const logNow = typeof options.actionLog === "function" ? options.actionLog : () => options.actionLog as ActionLog
    const listeners = new Set<(bar: ActionBarData) => void>()

    const get = (): ActionBarData => viewActionBar(getWorkspace(), view)

    const write = (index: number, value: ActionBarSlot | null): void => {
        const bar = get()
        const slots = bar.slots.slice()
        slots[index] = value
        const next: ActionBarData = { slots }
        setWorkspace(withViewActionBar(getWorkspace() ?? {}, view, next))
        for (const l of listeners) l(next)
    }

    return {
        view,
        log: () => logNow() ?? null,
        get,
        slot: index => get().slots[index] ?? null,
        setSlot(index, value, label) {
            if (index < 0 || index >= ACTION_BAR_SLOT_COUNT) return
            const before = get().slots[index] ?? null
            if (before === value) return
            write(index, value)
            logNow()?.append({
                id: `view-bar-${view}-${Date.now()}-${nextViewBarActionId++}`,
                scope: "graph",
                kind: "action-bar-slot",
                label,
                timestamp: Date.now(),
                apply() { write(index, value) },
                revert() { write(index, before) },
            })
        },
        subscribe(listener) {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
    }
}
