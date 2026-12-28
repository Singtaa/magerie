// `magerie extension new | list | check | run` (docs/develop-your-own-tool.md
// Part 8): four tools over MCPContext.extensions(). The extensions module
// answers; these say what each verb takes.

import type { MCPContext, MCPExtensionAnswer, MCPExtensions, ToolCallResult, ToolHandler } from "./types"
import { errorResult } from "./toolResults"

const NONE = "No extensions load in this Magerie (a background export's own instance loads none)."

function toResult(a: MCPExtensionAnswer): ToolCallResult {
    return { content: [{ type: "text", text: a.text }], structuredContent: a.data, ...(a.ok ? {} : { isError: true }) }
}

function answer(ctx: MCPContext, ask: (x: MCPExtensions) => MCPExtensionAnswer | Promise<MCPExtensionAnswer>): ToolCallResult | Promise<ToolCallResult> {
    const x = ctx.extensions?.() ?? null
    if (!x) return errorResult(NONE)
    const a = ask(x)
    return a instanceof Promise ? a.then(toResult) : toResult(a)
}

const ID = { type: "string", description: "The extension's folder name: lowercase letters, digits and single hyphens, such as \"sprite-sheet\"." }

const extensionListTool: ToolHandler = {
    definition: {
        name: "extension_list",
        title: "List Extensions",
        description:
            "The person's extensions (their own commands, in the extensions folder): each one loaded, or broken with " +
            "the reason and the file and line; its commands with their ids, labels, args and keys; and a default key " +
            "that stayed unbound because another command holds it. A guide: magerie://docs/extensions.",
        inputSchema: { type: "object", properties: {} },
        annotations: { readOnlyHint: true },
    },
    handle: (_args, ctx) => answer(ctx, x => x.list()),
}

const extensionCheckTool: ToolHandler = {
    definition: {
        name: "extension_check",
        title: "Check an Extension",
        description:
            "Reads an extension's folder afresh, as a reload would, in a throwaway runtime that registers nothing: " +
            "does extension.json parse, does setup run, are the command ids and args right. Answers the reasons with " +
            "the file and line, and the warnings: an unknown extension.json field, a default key another command holds.",
        inputSchema: { type: "object", properties: { id: ID }, required: ["id"] },
        annotations: { readOnlyHint: true },
    },
    handle(args, ctx) {
        if (typeof args.id !== "string" || args.id === "") return errorResult("extension_check needs an id, such as {\"id\":\"sprite-sheet\"}.")
        const id = args.id
        return answer(ctx, x => x.check(id))
    },
}

const extensionNewTool: ToolHandler = {
    definition: {
        name: "extension_new",
        title: "New Extension",
        description:
            "Makes a starter extension in the extensions folder: extension.json, an extension.js with one working " +
            "command, and a README. It loads at once; edit extension.js and it reloads on save. Refused when the " +
            "folder exists. Answers its path and its command.",
        inputSchema: { type: "object", properties: { id: ID }, required: ["id"] },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    handle(args, ctx) {
        if (typeof args.id !== "string" || args.id === "") return errorResult("extension_new needs an id, such as {\"id\":\"sprite-sheet\"}.")
        const id = args.id
        return answer(ctx, x => x.create(id))
    },
}

const extensionRunTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "extension_run",
        title: "Run an Extension Command",
        description:
            "Runs an extension's command as its key would: one undo step named after its label, or none, all or " +
            "nothing. Answers what run returned, the undo step, the files it wrote, its console, and the time. " +
            "Refused while the person is drawing or dragging (run it again when they let go). A write outside the " +
            "folders the person allowed asks them; if they allow it, the command runs again by itself.",
        inputSchema: {
            type: "object",
            properties: {
                command: { type: "string", description: "<extension>.<command>, such as \"sprite-sheet.packSheet\" (extension_list shows them)." },
                args: { type: "object", description: "The command's args by name, such as {\"columns\":4}. A missing one takes its default." },
            },
            required: ["command"],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    handle(args, ctx) {
        if (typeof args.command !== "string" || args.command === "") return errorResult("extension_run needs a command, such as {\"command\":\"sprite-sheet.packSheet\"}.")
        const given = args.args ?? {}
        if (typeof given !== "object" || given === null || Array.isArray(given)) return errorResult("extension_run: args is an object of the command's args by name, such as {\"columns\":4}.")
        const command = args.command
        return answer(ctx, x => x.run(command, given as Record<string, unknown>))
    },
}

export const EXTENSION_TOOLS: ToolHandler[] = [extensionListTool, extensionCheckTool, extensionNewTool, extensionRunTool]
