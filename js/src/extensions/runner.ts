// How a command runs from where the person or their AI calls it (Part 8):
// a key or an Action Bar slot, or an agent's `magerie extension run`. The
// runner reads the board and its selection at the press, never runs over a
// stroke or a drag, says what failed on a card, and notes a run that made a
// step as the board's last command, so Cmd+Alt+digit binds it to a slot.

import type { ReplayableCommand } from "../action-bar"
import { commandMemoryFor } from "../action-bar"
import type { ExtensionHost } from "./host"
import type { ExtensionFolderAnswer, ExtensionRunFrom, ExtensionRunner, ExtensionRunnerOptions, ExtensionRunResult } from "./types"

/** What an agent's run answers while the person has the pointer down. */
export const BUSY_FOR_AGENT = "The person is drawing or dragging: run it again when they let go."
/** The card a key or slot pressed mid-gesture shows. */
export const BUSY_FOR_PERSON = "Let go first, then press again."

/** What an agent's run that asked says before the person answers. */
export function askedLine(folder: string): string {
    return `Asked the person to allow ${folder}; if they do, it runs again.`
}

/** The busy card goes by itself: the next press after letting go works. */
const BUSY_CARD_MS = 3000

/** A slot's command name for an extension command: never a board one's. */
const SLOT_PREFIX = "extension:"

/** The extension command a slot's command names, or null for another kind. */
export function extensionCommandOf(command: Pick<ReplayableCommand, "name">): string | null {
    return command.name.startsWith(SLOT_PREFIX) ? command.name.slice(SLOT_PREFIX.length) : null
}

/** What a slot keeps of a run: its id, its args as given, its label. */
function slotCommand(commandId: string, label: string, args: Record<string, unknown>): ReplayableCommand {
    const first = Object.values(args)[0]
    const detail = first === undefined ? undefined : typeof first === "string" ? first : JSON.stringify(first)
    return {
        view: "board", name: SLOT_PREFIX + commandId, label: detail ? `${label} ${detail}` : label, title: label,
        ...(detail ? { detail } : {}), params: { ...args }, needs: "none",
    }
}

/** "Replaced walk_01.png (the old one is in the Trash)." */
function replacedLine(files: readonly string[]): string {
    return files.length === 1
        ? `Replaced ${magerie.fs.basename(files[0])} (the old one is in the Trash).`
        : `Replaced ${files.length} files (the old ones are in the Trash).`
}

/** "extension.js:24, frame 3 is empty". */
function failureLine(result: ExtensionRunResult): string {
    const e = result.error
    if (!e) return "It failed."
    return e.where ? `${e.where.file}:${e.where.line}, ${e.message}` : e.message
}

export function createExtensionRunner(host: ExtensionHost, options: ExtensionRunnerOptions): ExtensionRunner {
    const runner: ExtensionRunner = {
        run(commandId: string, args: Record<string, unknown>, from: ExtensionRunFrom): ExtensionRunResult {
            const label = host.command(commandId)?.label ?? commandId
            const person = from !== "agent"
            const refused = (message: string): ExtensionRunResult => ({ success: false, commandId, undoSteps: 0, undoLabel: label, files: [], console: [], calls: 0, ms: 0, error: { message } })
            // Nothing is queued: the board may change under a run that waits.
            if (options.busy()) {
                if (person) options.notify({ id: `extension.busy.${commandId}`, title: label, body: BUSY_FOR_PERSON, tone: "neutral", durationMs: BUSY_CARD_MS })
                return refused(person ? BUSY_FOR_PERSON : BUSY_FOR_AGENT)
            }
            const board = options.board()
            const log = options.log()
            const result = board && log
                ? host.run(commandId, args, { windowId: options.windowId(), selection: options.selection(), busy: null }, board)
                : refused(`${label} needs an open board.`)
            if (!result.success && result.needsFolder !== undefined) {
                // A write outside the person's grants: ask them. Allowing
                // runs it again with the same args. The person's Allow is
                // the press: an agent's answer has gone, so a failure then
                // is the person's card.
                const extension = commandId.slice(0, commandId.indexOf("."))
                const name = host.get(extension)?.manifest?.name ?? extension
                const folder = result.needsFolder
                const againFrom: ExtensionRunFrom = person ? from : "key"
                // An agent's answer waits for the person's (extensionsForAgents).
                let settle: (answer: ExtensionFolderAnswer) => void = () => {}
                const answer = person ? null : new Promise<ExtensionFolderAnswer>(resolve => { settle = resolve })
                const asked = options.askFolder?.({
                    extension, name, folder,
                    again: () => {
                        const rerun = runner.run(commandId, args, againFrom)
                        settle({ allowed: true, rerun })
                        return rerun
                    },
                    declined: () => settle({ allowed: false }),
                }) ?? false
                if (person) {
                    if (!asked) options.notify({ id: `extension.run.${commandId}`, title: `${label} failed`, body: failureLine(result), tone: "error" })
                    return result
                }
                const then = asked ? askedLine(folder) : "No one is at this board to allow it."
                return {
                    ...result,
                    error: { ...(result.error ?? { message: "" }), message: `${result.error?.message ?? ""} ${then}`.trim() },
                    ...(asked && answer ? { answer } : {}),
                }
            }
            if (!result.success) {
                if (person) options.notify({ id: `extension.run.${commandId}`, title: `${label} failed`, body: failureLine(result), tone: "error" })
                return result
            }
            if (result.undoSteps > 0 && log) commandMemoryFor(log).note(slotCommand(commandId, label, args), log.peekUndo())
            // A success says nothing, but a file it replaced is said.
            if (person && result.replaced && result.replaced.length > 0) {
                options.notify({ id: `extension.replaced.${commandId}`, title: label, body: replacedLine(result.replaced), tone: "neutral" })
            }
            return result
        },
    }
    return runner
}
