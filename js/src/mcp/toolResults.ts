// The shapes every tool answers in, and which window a call means. Shared by
// tools.ts and the tools that live with their feature (waitIdle.ts,
// pictureBoard.ts).

import type { MCPContext, ToolCallResult } from "./types"

export function jsonResult(data: Record<string, unknown>): ToolCallResult {
    return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        structuredContent: data,
    }
}

export function errorResult(message: string): ToolCallResult {
    return { content: [{ type: "text", text: message }], isError: true }
}

/** The call's windowId, else the active window. */
export function resolveWindowId(args: Record<string, unknown>, ctx: MCPContext): string {
    const explicit = args.windowId as string | undefined
    if (explicit) return explicit
    const active = ctx.getActiveWindowId()
    if (!active) throw new Error("No active window. Specify windowId explicitly.")
    return active
}

/** A non-empty string argument, else throws naming it. */
export function requireString(args: Record<string, unknown>, key: string): string {
    const value = args[key]
    if (typeof value !== "string" || value.length === 0) {
        throw new Error(`Missing required parameter: ${key}`)
    }
    return value
}
