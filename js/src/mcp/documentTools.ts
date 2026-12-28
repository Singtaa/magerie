// The document tools: save, new, rename, open (one board's file and name),
// and the answer to Recover Document on a headless board.
// Registered by getAllTools in tools.ts.

import type { ToolHandler, ToolCallResult, MCPContext } from "./types"
import { jsonResult, errorResult, resolveWindowId, requireString } from "./toolResults"

export const saveDocumentTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "save_document",
        title: "Save Document",
        description:
            "Save the open board as a .mage file, the same save Cmd+S runs, with no dialog. " +
            "Pass filePath (an absolute path ending in .mage) to save there: like Save As, the window's document " +
            "becomes that file and later saves go to it. Omit filePath to save to the document's current file " +
            "(an untitled board has none, so its first save needs filePath). " +
            "An existing file is replaced only when it is this document's own file; any other existing name is refused. " +
            "Hidden folders, system folders and app data are refused, like export_image. " +
            "The magerie://windows resource shows the document's filePath and isDirty.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: {
                    type: "string",
                    description: "Target window ID. Omit to use the active window.",
                },
                filePath: {
                    type: "string",
                    description: "Destination: an absolute path ending in .mage. Omit to save to the current file.",
                },
            },
        },
        outputSchema: {
            type: "object",
            properties: {
                success: { type: "boolean" },
                filePath: { type: "string", description: "The file the document was saved to." },
            },
            required: ["success"],
        },
        annotations: {
            readOnlyHint: false,
            destructiveHint: false,
        },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        const filePath = typeof args.filePath === "string" && args.filePath.length > 0 ? args.filePath : undefined
        const result = ctx.saveDocument(windowId, filePath)
        if (!result.success) return errorResult(result.error ?? "Save failed.")
        return jsonResult({ success: true, filePath: result.filePath })
    },
}

export const newDocumentTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "new_document",
        title: "New Document",
        description:
            "Replace the open board with a fresh, untitled one, in place (the same window, or the same headless " +
            "instance). Refused when the board has unsaved changes, unless discard is true: save first with " +
            "save_document to keep them. The new board has no file until its first save_document with a filePath.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                discard: { type: "boolean", description: "Drop unsaved changes instead of refusing. Default false." },
            },
        },
        outputSchema: {
            type: "object",
            properties: { success: { type: "boolean" } },
            required: ["success"],
        },
        annotations: { readOnlyHint: false, destructiveHint: true },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        const result = ctx.newDocument(windowId, args.discard === true)
        if (!result.success) return errorResult(result.error ?? "New document failed.")
        return jsonResult({ success: true })
    },
}

export const renameBoardTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "rename_board",
        title: "Rename the Board",
        description:
            "Give the board a new name: the name in the title bar pill, the window's title, and the name " +
            "`magerie --target <name>` (and magerie_list) finds this window by. The same as the person clicking the pill " +
            "and typing: the document becomes unsaved, and its file keeps its name until the next Save As.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                name: { type: "string", description: "The new name, such as \"Foobar\"." },
            },
            required: ["name"],
        },
        outputSchema: {
            type: "object",
            properties: { success: { type: "boolean" }, name: { type: "string" } },
            required: ["success"],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        if (typeof args.name !== "string") return errorResult("rename_board needs a name, such as {\"name\":\"Foobar\"}.")
        const result = ctx.renameBoard(windowId, args.name)
        if (!result.success) return errorResult(result.error ?? "Rename failed.")
        return jsonResult({ success: true, name: result.name })
    },
}

export const workingSizeTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "working_size",
        title: "Working Size",
        description:
            "The board's Working Size: every picture on the board is made at Full, Half, Quarter or Eighth of its size, " +
            "so a heavy board drags live and the dials look the same at each size, only softer. Exports always write at Full. " +
            "Saved with the document. Pass size to set it (as the person does in the board name's popover); omit it to read it.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                size: { type: "string", enum: ["Full", "Half", "Quarter", "Eighth"], description: "The size to work at. Omit to read." },
            },
        },
        outputSchema: {
            type: "object",
            properties: { success: { type: "boolean" }, size: { type: "string" } },
            required: ["success"],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        if (args.size !== undefined && typeof args.size !== "string") return errorResult("working_size takes a size such as {\"size\":\"Half\"}, or none to read it.")
        const result = ctx.workingSize(windowId, args.size as string | undefined)
        if (!result.success) return errorResult(result.error ?? "The Working Size could not be set.")
        return jsonResult({ success: true, size: result.size })
    },
}

export const openDocumentTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "open_document",
        title: "Open Document",
        description:
            "Open a .mage file in place of the open board, from any readable folder (not only recent documents). " +
            "Later saves go to that file. Refused when the board has unsaved changes, unless discard is true. " +
            "Hidden folders, system folders and app data are refused, like import_images. " +
            "Read the board afterwards from magerie://window/{windowId}/graph.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                filePath: { type: "string", description: "The document: an absolute path ending in .mage." },
                discard: { type: "boolean", description: "Drop unsaved changes instead of refusing. Default false." },
            },
            required: ["filePath"],
        },
        outputSchema: {
            type: "object",
            properties: {
                success: { type: "boolean" },
                filePath: { type: "string" },
            },
            required: ["success"],
        },
        annotations: { readOnlyHint: false, destructiveHint: true },
    },

    async handle(args: Record<string, unknown>, ctx: MCPContext): Promise<ToolCallResult> {
        const windowId = resolveWindowId(args, ctx)
        const filePath = requireString(args, "filePath")
        const result = await ctx.openDocument(windowId, filePath, args.discard === true)
        if (!result.success) return errorResult(result.error ?? `Could not open ${filePath}.`)
        return jsonResult({ success: true, filePath: result.filePath ?? filePath })
    },
}

export const recoverDocumentTool: ToolHandler = {
    // Not changesBoard: it is the answer the board's edits wait on (#710).
    definition: {
        name: "recover_document",
        title: "Answer Recover Document",
        description:
            "Answer the \"Recover Document?\" dialog a Magerie shows after it quit unexpectedly, as its buttons do: " +
            "choice \"restore\" brings the crashed board back (unsaved), \"dismiss\" deletes it and opens the board as at a launch. " +
            "While it is up, every tool that changes the board is blocked. " +
            "Only on a headless Magerie (started with `magerie start`), whose dialog only ever offers a headless board's own work; " +
            "in a person's window it refuses, and the person answers it.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                choice: { type: "string", enum: ["restore", "dismiss"], description: "Restore the crashed board, or dismiss (delete) it." },
            },
            required: ["choice"],
        },
        outputSchema: {
            type: "object",
            properties: { success: { type: "boolean" }, choice: { type: "string" } },
            required: ["success"],
        },
        annotations: { readOnlyHint: false, destructiveHint: true },
    },

    async handle(args: Record<string, unknown>, ctx: MCPContext): Promise<ToolCallResult> {
        const windowId = resolveWindowId(args, ctx)
        const choice = requireString(args, "choice")
        if (choice !== "restore" && choice !== "dismiss") return errorResult(`choice must be "restore" or "dismiss", not "${choice}".`)
        const result = await ctx.answerRecovery(windowId, choice)
        if (!result.success) return errorResult(result.error ?? "The dialog was not answered.")
        return jsonResult({ success: true, choice })
    },
}
