import { useEffect, useReducer } from "react"
import type { ActionLog, ActionLogState } from "../../actions"

/** Re-renders the caller on each action-log state change (append, undo, redo)
 *  while `enabled`: for a component that reads the log at render. The board
 *  does not re-render for it (#943). */
export function useActionLogTick(log: ActionLog, enabled = true): void {
    const [, tick] = useReducer((n: number) => n + 1, 0)
    useEffect(() => {
        if (!enabled) return
        return log.subscribe(e => { if (e.type === "stateChanged") tick() })
    }, [log, enabled])
}

/** The log's undo state (every scope: what Cmd+Z walks), current at each
 *  change: for a component that shows it. */
export function useUndoState(log: ActionLog): ActionLogState {
    useActionLogTick(log)
    return log.getState()
}
