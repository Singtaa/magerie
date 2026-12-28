import { createCommand } from "../../commands"
import type { Command, CommandContext } from "../../commands"
import type { SelectionContext } from "./types"

/** Arrays, for JSON serialization. */
interface SelectionPayload {
    previousSelection: string[]
    newSelection: string[]
}

function getSelectionLabel(prev: Set<string>, next: Set<string>): string {
    if (next.size === 0) return "Clear selection"
    if (prev.size === 0 && next.size === 1) return "Select node"
    if (next.size === 1) return "Select node"
    return `Select ${next.size} nodes`
}

export function createSelectionCommand(
    previousSelection: Set<string>,
    newSelection: Set<string>,
    label?: string
): Command<SelectionContext> {
    const payload: SelectionPayload = {
        previousSelection: Array.from(previousSelection),
        newSelection: Array.from(newSelection),
    }

    return createCommand<SelectionContext, SelectionPayload>({
        type: "selection.change",
        label: label ?? getSelectionLabel(previousSelection, newSelection),
        payload,

        execute: (ctx, payload) => {
            ctx.setSelectedNodeIds(new Set(payload.newSelection))
        },

        undo: (ctx, payload) => {
            ctx.setSelectedNodeIds(new Set(payload.previousSelection))
        },

        canMerge: (other) => {
            return other.type === "selection.change"
        },

        merge: (other, payload) => {
            // Keep our previous, take the other's new (read through toJSON).
            const otherJson = other.toJSON?.()
            if (!otherJson) {
                // Fallback: if toJSON not available, just return a command with our state
                return createSelectionCommand(
                    new Set(payload.previousSelection),
                    new Set(payload.newSelection)
                )
            }
            const otherPayload = otherJson.payload as unknown as SelectionPayload
            return createSelectionCommand(
                new Set(payload.previousSelection),
                new Set(otherPayload.newSelection)
            )
        },
    })
}
