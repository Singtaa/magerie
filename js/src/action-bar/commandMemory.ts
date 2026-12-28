// "The last command you ran" (Action Bar 2, docs/design/action-bar-2.md
// section 2): each command is noted with the undo step it made, and the last
// one is the newest whose step is still applied. Undo it and the one before
// is last; redo it and it is last again. Kept per view, one memory per log,
// so the board and the editors that share a log share it.

import type { Action, ActionLog } from "../actions"
import type { CommandMemory, CommandView, ReplayableCommand } from "./types"
import { formatShortcutForDisplay } from "../keybindings"
import { slotKeyLabel } from "./slots"

/** Noted commands kept per memory; older ones drop off. */
const MEMORY_LIMIT = 64

function createCommandMemory(log: ActionLog): CommandMemory {
    let noted: Array<{ command: ReplayableCommand; actionId: string }> = []
    return {
        note(command: ReplayableCommand, action: Action | null) {
            if (!action) return
            noted = noted.filter(n => n.actionId !== action.id)
            noted.push({ command, actionId: action.id })
            if (noted.length > MEMORY_LIMIT) noted = noted.slice(noted.length - MEMORY_LIMIT)
        },
        last(view: CommandView) {
            const actions = log.getActions()
            const applied = new Set<string>()
            const cursor = log.getCursor()
            for (let i = 0; i < cursor && i < actions.length; i++) applied.add(actions[i].id)
            const live = new Set(actions.map(a => a.id))
            // A step gone from the log can never come back.
            noted = noted.filter(n => live.has(n.actionId))
            for (let i = noted.length - 1; i >= 0; i--) {
                const n = noted[i]
                if (n.command.view === view && applied.has(n.actionId)) return n.command
            }
            return null
        },
    }
}

/** Steps that are paint: after one, Cmd+Alt+digit binds the tool, its brush
 *  and colour, which is what replaying a stroke would mean (design section 2). */
const STROKE_KINDS: ReadonlySet<string> = new Set(["paint-stroke", "paint-group"])

/** The newest step still applied, or null. A slot edit (a bind) is not a
 *  step of the work, so binding twice in a row binds the same thing. */
function newestStep(log: ActionLog): Action | null {
    const actions = log.getActions()
    for (let i = Math.min(log.getCursor(), actions.length) - 1; i >= 0; i--) {
        if (actions[i].kind !== "action-bar-slot") return actions[i]
    }
    return null
}

/** Was the newest step still applied a stroke? */
export function lastStepWasStroke(log: ActionLog): boolean {
    const step = newestStep(log)
    return step !== null && STROKE_KINDS.has(step.kind)
}

const memories = new WeakMap<ActionLog, CommandMemory>()

/** The memory of `log`'s commands, made on first use. */
export function commandMemoryFor(log: ActionLog): CommandMemory {
    let m = memories.get(log)
    if (!m) {
        m = createCommandMemory(log)
        memories.set(log, m)
    }
    return m
}

/** Why Cmd+Alt+digit bound nothing, in a line for above the bar. `example`
 *  names a command of the view ("Align Left", "Extrude"); `toolTaken` is
 *  whether the view binds a paint tool after a stroke. */
export function bindRefusal(log: ActionLog, slot: number, example: string, toolTaken: boolean): string {
    const keys = formatShortcutForDisplay(`Cmd+Alt+${slotKeyLabel(slot)}`)
    const step = newestStep(log)
    if (!step) return `Nothing to bind yet. Run a command such as ${example}, then ${keys}.`
    if (toolTaken && lastStepWasStroke(log)) return `Pick a paint tool, then ${keys} binds it with its brush.`
    return `${step.label} can't be replayed. ${keys} binds a command such as ${example}.`
}
