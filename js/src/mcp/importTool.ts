// import_images: files from disk onto the board, as a person's drop makes
// them. A picture becomes an Image node holding the file; a video a Video
// node holding the file, copied in as a paste copies it, or with video:
// "link" a Video Proxy on the file, as the drop's Link to File. A video's
// web address downloads and copies in, as Cmd+V of one. A sound becomes an
// Audio node holding the file, as a drop embeds it, never linked; a sound's
// address downloads too. A .glb becomes one Scene node holding the model, a
// table a Spreadsheet node. One tool, so an agent and `magerie import`
// learn one name for all of them.

import type { ToolHandler, ToolCallResult, MCPContext } from "./types"
import { VIDEO_FILE_EXTENSIONS, AUDIO_FILE_EXTENSIONS } from "../video"
import { GLB_FILE_EXTENSIONS } from "../node-graph"
import { TABLE_FILE_EXTENSIONS } from "../spreadsheet"
import { extensionOf } from "./pathPolicy"
import { jsonResult, errorResult, resolveWindowId } from "./toolResults"

interface ImportItem {
    filePath?: string
    url?: string
    video?: string
    position?: { x: number; y: number }
    label?: string
    place?: string
    beside?: string
}

interface ImportRow {
    filePath?: string
    url?: string
    nodeId: string | null
    error?: string
}

const VIDEO_ENDINGS = VIDEO_FILE_EXTENSIONS.map(e => e.slice(1))
const AUDIO_ENDINGS = AUDIO_FILE_EXTENSIONS.map(e => e.slice(1))
const MODEL_ENDINGS = GLB_FILE_EXTENSIONS.map(e => e.slice(1))
const TABLE_ENDINGS = TABLE_FILE_EXTENSIONS.map(e => e.slice(1))

type ImportKind = "picture" | "video" | "audio" | "model" | "table"

/** What an item is, by its file's ending or its address's: an address that
 *  names no sound is a video's. */
function kindOf(item: ImportItem): ImportKind {
    if (typeof item.url === "string") {
        const path = item.url.replace(/^[a-z]+:\/\/[^/]*/i, "").split(/[?#]/)[0]
        return AUDIO_ENDINGS.includes(extensionOf(path)) ? "audio" : "video"
    }
    if (typeof item.filePath !== "string") return "picture"
    const ending = extensionOf(item.filePath)
    if (MODEL_ENDINGS.includes(ending)) return "model"
    if (TABLE_ENDINGS.includes(ending)) return "table"
    return VIDEO_ENDINGS.includes(ending) ? "video" : AUDIO_ENDINGS.includes(ending) ? "audio" : "picture"
}

/** One item's node: an id now for a picture, later for a video or a sound.
 *  Throws why not. */
function importOne(item: ImportItem, windowId: string, ctx: MCPContext): string | null | Promise<string> {
    const place = item.place === "view" ? "view" : undefined
    const beside = typeof item.beside === "string" ? item.beside : undefined
    if (item.video !== undefined && item.video !== "copy" && item.video !== "link") {
        throw new Error(`video is "copy" or "link", not ${JSON.stringify(item.video)}.`)
    }
    const kind = kindOf(item)
    if (kind !== "video" && item.video !== undefined) {
        throw new Error(`video applies to a video (${VIDEO_FILE_EXTENSIONS.join(", ")}); this is not one.${kind === "audio" ? " A sound is always copied into the board." : ""}`)
    }
    if (kind === "picture") return ctx.importImage(windowId, item.filePath as string, item.position, item.label, place, beside)
    if (kind === "model") return ctx.importModel(windowId, item.filePath as string, item.position, item.label, place, beside)
    if (kind === "table") return ctx.importTable(windowId, item.filePath as string, item.position, item.label, place, beside)
    const source = typeof item.url === "string" ? { url: item.url } : { filePath: item.filePath as string }
    if (kind === "audio") return ctx.importAudio(windowId, source, item.position, item.label, place, beside)
    return ctx.importVideo(windowId, source, item.video === "link" ? "link" : "copy", item.position, item.label, place, beside)
}

function rowFor(item: ImportItem, nodeId: string | null, error?: string): ImportRow {
    const named = typeof item.url === "string" ? { url: item.url } : { filePath: item.filePath }
    return { ...named, nodeId, ...(error !== undefined ? { error } : {}) }
}

const message = (e: unknown) => e instanceof Error ? e.message : String(e)

function answer(results: ImportRow[]): ToolCallResult {
    const summary = { imported: results.filter(r => r.nodeId !== null).length, total: results.length, results }
    const left = results.filter(r => r.nodeId === null)
    if (left.length === 0) return jsonResult(summary)
    // #1342: an agent reads isError (the CLI's exit 22) as the answer, so
    // a file left out makes the whole call an error, naming the nodes that
    // did land so a retry sends only the rest.
    const landed = results.filter(r => r.nodeId !== null)
    const head = landed.length === 0
        ? `Imported none of ${results.length}.`
        : `Imported ${landed.length} of ${results.length}: ${landed.map(r => `${r.filePath ?? r.url} as node ${r.nodeId}`).join(", ")}. Those are on the board.`
    const why = left.map(r => `  ${r.filePath ?? r.url}: ${r.error ?? "not imported"}`).join("\n")
    return { content: [{ type: "text", text: `${head}\nNot imported:\n${why}` }], structuredContent: summary, isError: true }
}

export const importImagesTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "import_images",
        title: "Import Files",
        description:
            "Import picture, video, audio, model and table files from disk onto the board, as when a user drops them. " +
            "A picture becomes an Image node with the image's own pixel size as its canvas. " +
            `A video (${VIDEO_FILE_EXTENSIONS.join(", ")}) becomes a Video node; ` +
            "with video: \"link\" it is instead a Video Proxy that plays the file where it is (the drop's Link to File). " +
            `A sound (${AUDIO_FILE_EXTENSIONS.join(", ")}) becomes an Audio Source node, its output a clip to wire into a Timeline. ` +
            "A model (.glb) becomes one Scene node holding its objects, meshes and pictures, with no other nodes; the scene tool lights and moves them. " +
            `A table (${TABLE_FILE_EXTENSIONS.join(", ")}) becomes a Spreadsheet node; the sheet tool reads and writes its cells. ` +
            "Each file is copied into the document, so the board keeps it if the file later moves; a linked video is not, and a sound is never linked. " +
            "A video's or a sound's web address (url, http or https) is downloaded and copied in, as a paste of one; an address ending in a sound's ending is a sound, any other a video. " +
            "The answer comes once every video, sound and model is copied in. " +
            "Provide positions to arrange them on the board; otherwise they stack at the origin. " +
            "A file that is not imported (a hidden folder, no such file, not a file the board takes) makes the result an error naming it and why; the nodes that did land are named too.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: {
                    type: "string",
                    description: "Target window ID. Omit to use the active window.",
                },
                images: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            filePath: { type: "string", description: "Absolute path to the picture, video, sound, .glb or table file." },
                            url: { type: "string", description: "Instead of filePath: a video's or a sound's web address, downloaded and copied in." },
                            video: {
                                type: "string",
                                enum: ["copy", "link"],
                                description: "For a video: \"copy\" (the default) holds it inside the board; \"link\" plays the file where it is.",
                            },
                            position: {
                                type: "object",
                                properties: {
                                    x: { type: "number" },
                                    y: { type: "number" },
                                },
                                description: "Position on the board. Omit for automatic placement on a visible board, or the origin without a view.",
                            },
                            label: { type: "string", description: "Display label for the node. A video or a sound is named for its file without one." },
                            beside: {
                                type: "string",
                                description: "A node's id or label (any case): the new node goes right of it, level with its top, clear of the rest, then selected. For a result beside what it answers, before and after side by side. A name no node or several have is refused.",
                            },
                            place: {
                                type: "string",
                                enum: ["view"],
                                description: "\"view\" (with no position): where the person is looking, clear of the other nodes, then selected; the view moves only to show all of it. What `magerie import` sends.",
                            },
                        },
                    },
                    description: "The files to import, in order.",
                },
            },
            required: ["images"],
        },
        outputSchema: {
            type: "object",
            properties: {
                imported: { type: "number", description: "How many files became nodes." },
                total: { type: "number" },
                results: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            filePath: { type: "string" },
                            url: { type: "string" },
                            nodeId: { type: ["string", "null"] },
                            error: { type: "string" },
                        },
                    },
                },
            },
            required: ["imported", "total", "results"],
        },
        annotations: {
            readOnlyHint: false,
        },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult | Promise<ToolCallResult> {
        const windowId = resolveWindowId(args, ctx)
        const items = args.images as ImportItem[]
        if (!Array.isArray(items) || items.length === 0) {
            return errorResult("images must be a non-empty array")
        }
        const results: ImportRow[] = []
        // Pictures only: answered at once, as before videos.
        if (items.every(item => kindOf(item) === "picture")) {
            for (const item of items) {
                try {
                    results.push(rowFor(item, importOne(item, windowId, ctx) as string | null))
                } catch (e) {
                    results.push(rowFor(item, null, message(e)))
                }
            }
            return answer(results)
        }
        // In order, each landing before the next is placed clear of it.
        return (async () => {
            for (const item of items) {
                try {
                    results.push(rowFor(item, await importOne(item, windowId, ctx)))
                } catch (e) {
                    results.push(rowFor(item, null, message(e)))
                }
            }
            return answer(results)
        })()
    },
}
