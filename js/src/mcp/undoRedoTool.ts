// undo_redo: one step at a time through the history the person shares, each
// step named as the board's history has it (#1343), optionally kept to one
// node's own steps. Undo takes back the agent's own steps and skips the
// person's, as the person's Cmd+Z skips the agent's (ownSteps.ts).

import type { ToolHandler, ToolCallResult, MCPContext } from "./types"
import { jsonResult, errorResult, resolveWindowId, requireString } from "./toolResults"

export const undoRedoTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "undo_redo",
        title: "Undo or Redo",
        description:
            "Undo or redo graph operations. " +
            "The history is the one the person shares, but undo takes back only your own steps, newest first, and skips the person's (their Cmd+Z skips yours). " +
            "When the person changed the same node after your step, nothing runs and the error says why: tell the person, or leave it. " +
            "The answer names each step it applied (undone / redone) and the steps undo and redo would take next (undoLabel, redoLabel). " +
            "Graph operations include adding/removing nodes, changing parameters, " +
            "connecting ports, moving nodes, and paint strokes (each stroke is one step). " +
            "Pass `steps` to revert several at once (e.g. a 12-stroke drawing). " +
            "Pass `nodeId` to keep to one node's own steps (a Mesh node's mesh calls, an Image node's strokes): " +
            "a step runs only while the next one is that node's, so another node's or the graph's work is never undone; " +
            "when the next step is someone else's, nothing runs and the error names it (undo that first, or leave it).",
        inputSchema: {
            type: "object",
            properties: {
                windowId: {
                    type: "string",
                    description: "Target window ID. Omit to use the active window.",
                },
                direction: {
                    type: "string",
                    enum: ["undo", "redo"],
                    description: "Whether to undo or redo.",
                },
                steps: {
                    type: "number",
                    description: "How many steps to apply: a whole number from 1 to 50 (default 1); any other value is refused and nothing runs. Stops early when history runs out.",
                },
                nodeId: {
                    type: "string",
                    description: "Only this node's own steps: stops at the first step that is another node's or the graph's.",
                },
            },
            required: ["direction"],
        },
        outputSchema: {
            type: "object",
            properties: {
                success: { type: "boolean", description: "True when at least one step applied." },
                direction: { type: "string", enum: ["undo", "redo"] },
                stepsApplied: { type: "number" },
                stoppedAt: { type: "object", description: "With nodeId: the next step, another's, where it stopped (scope, label)." },
                refused: { type: "string", description: "Why it stopped before `steps`: the next step of yours cannot go alone (the person changed that node after it)." },
                canUndo: { type: "boolean" },
                canRedo: { type: "boolean" },
                undoCount: { type: "number", description: "Steps undo can still take. Absent when the board does not say." },
                redoCount: { type: "number", description: "Steps redo can still take. Absent when the board does not say." },
                undone: { type: "array", items: { type: "string" }, description: "Undo: the name of each step undone, in order. Compare with the names your own calls made. Absent when the board does not name its steps." },
                redone: { type: "array", items: { type: "string" }, description: "Redo: the name of each step redone, in order. Absent when the board does not name its steps." },
                undoLabel: { type: ["string", "null"], description: "The step undo would take next (null: none). Absent when the board does not name its steps." },
                redoLabel: { type: ["string", "null"], description: "The step redo would take next (null: none). Absent when the board does not name its steps." },
            },
            required: ["success", "direction", "stepsApplied"],
        },
        annotations: {
            readOnlyHint: false,
        },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        const direction = requireString(args, "direction")
        if (direction !== "undo" && direction !== "redo") {
            return errorResult('direction must be "undo" or "redo"')
        }
        // A count the caller did not mean is refused, never rounded or
        // clamped into steps it did not ask for (steps 0 undid one).
        if (args.steps !== undefined && !(typeof args.steps === "number" && Number.isInteger(args.steps) && args.steps >= 1 && args.steps <= 50)) {
            return errorResult(`steps must be a whole number from 1 to 50, not ${JSON.stringify(args.steps)}: nothing ran.`)
        }
        const steps = (args.steps as number | undefined) ?? 1

        const nodeId = typeof args.nodeId === "string" && args.nodeId !== "" ? args.nodeId : null
        const nodeScope = nodeId === null ? null : `node:${nodeId}`
        // A node's steps: its own scope, or a paint epoch of it (node:<id>:<n>).
        const isNodes = (scope: string) => scope === nodeScope || scope.startsWith(`${nodeScope}:`)
        if (nodeId !== null && ctx.peekHistory(windowId) === null) {
            return errorResult("undo_redo nodeId: this board does not say whose each step is, so nothing ran.")
        }
        let stepsApplied = 0
        let stoppedAt: { scope: string; label: string } | undefined
        let refused: string | undefined
        // Each step's name, read before it runs: the board's own history
        // says what it is (null: the board does not name its steps).
        const named = ctx.peekHistory(windowId) !== null
        const applied: string[] = []
        for (let i = 0; i < steps; i++) {
            const next = named ? ctx.peekHistory(windowId)?.[direction] ?? null : null
            if (nodeId !== null) {
                if (next === null) break
                if (!isNodes(next.scope)) {
                    stoppedAt = next
                    break
                }
            }
            const ok = direction === "undo" ? ctx.undo(windowId) : ctx.redo(windowId)
            if (typeof ok === "object") { refused = ok.refused; break }
            if (!ok) break
            stepsApplied++
            if (next) applied.push(next.label)
        }
        const after = named ? ctx.peekHistory(windowId) : null

        const state = ctx.getUndoState(windowId)
        if (stepsApplied === 0 && refused) return errorResult(`${refused} Nothing ran.`)
        if (stepsApplied === 0 && stoppedAt) {
            const whose = stoppedAt.scope === "graph" ? "the graph's" : stoppedAt.scope.startsWith("node:") ? `node ${stoppedAt.scope.slice(5).split(":")[0]}'s` : `${stoppedAt.scope}'s`
            return errorResult(`The next ${direction} step is ${whose} (${stoppedAt.label}), not node ${nodeId}'s: nothing ran. ${direction === "undo" ? "Undo" : "Redo"} it first without nodeId, or leave it.`)
        }
        return jsonResult({
            success: stepsApplied > 0,
            direction,
            stepsApplied,
            ...(stoppedAt ? { stoppedAt } : {}),
            ...(refused ? { refused } : {}),
            ...(state ?? {}),
            ...(after ? {
                [direction === "undo" ? "undone" : "redone"]: applied,
                undoLabel: after.undo?.label ?? null,
                redoLabel: after.redo?.label ?? null,
            } : {}),
        })
    },
}
