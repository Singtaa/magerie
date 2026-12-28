// picture_board: a PNG of the board itself, the nodes and wires as a person
// would see them (headless slice 2, docs/design/headless.md). Default: every
// node framed; nodeIds: those nodes framed; viewport: the view as it is.
//
// Framing moves the board's view for a moment, so it runs only in a
// headless instance, where nobody is watching (a picture is a
// read, and a read must not change what the person sees). The windowed app
// takes only `viewport`. The view and the chrome come back as they were.

import type { Graph } from "../graph-model"
import { NODE_WIDTH, NODE_HEIGHT } from "../graph-model"
import type { GraphCommandBridge } from "../node-graph"
import type { MCPAppRefs, ToolHandler, ToolCallResult, MCPContext } from "./types"
import { jsonResult, errorResult, resolveWindowId } from "./toolResults"
import { access } from "./pathPolicy"

/** The board element's testID (node-graph/NodeGraph.tsx). */
const BOARD_TEST_ID = "node-graph"

/** Longest edge of a board picture, in pixels. */
const BOARD_PICTURE_MAX_SIZE = 1024

export interface BoardPictureRequest {
    /** Frame these nodes; omitted or empty: every node. */
    nodeIds?: string[]
    /** The view as it stands, nothing moved. */
    viewport?: boolean
    /** Longest edge, 16 to BOARD_PICTURE_MAX_SIZE; never upscaled. */
    size?: number
}

export type BoardPicture =
    | { ok: true; png: Uint8Array; width: number; height: number; framing: "all" | "nodes" | "viewport"; nodes: number }
    | { ok: false; error: string }

const WINDOWED_FRAMING_REFUSAL =
    "Framing the board moves the view, so it runs only in a headless instance: here the view is the person's. " +
    "Pass viewport: true for the board as it is shown (magerie picture --board --viewport)."

/** World bounds of `ids` (all nodes when omitted), from the graph itself: a
 *  node added in the same batch has not rendered yet. Null when none match. */
export function nodeBounds(graph: Graph, ids?: readonly string[]): { minX: number; minY: number; maxX: number; maxY: number; count: number } | null {
    const wanted = ids && ids.length > 0 ? new Set(ids) : null
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, count = 0
    for (const n of graph.nodes) {
        if (wanted && !wanted.has(n.id)) continue
        const w = n.width ?? NODE_WIDTH
        const h = n.height ?? NODE_HEIGHT
        minX = Math.min(minX, n.x)
        minY = Math.min(minY, n.y)
        maxX = Math.max(maxX, n.x + w)
        maxY = Math.max(maxY, n.y + h)
        count++
    }
    return count > 0 ? { minX, minY, maxX, maxY, count } : null
}

/** Two frames: React commits the moved view (zoom-dependent detail
 *  included), then layout and paint catch up. */
function twoFrames(): Promise<void> {
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
}

function captureBoard(size: number): { png: Uint8Array; width: number; height: number } | string {
    const board = magerie.findElementByTestId(BOARD_TEST_ID)
    if (!board) return "The board is not on screen."
    const r = board.getScreenRect()
    const shot = magerie.window?.pictureRegion?.(r.x, r.y, r.width, r.height, size) ?? null
    return shot ?? "Could not read the board back (no frame drawn yet)."
}

export async function pictureBoard(refs: Pick<MCPAppRefs, "getGraph" | "getBridge" | "isHeadless" | "setBoardChromeHidden">, req: BoardPictureRequest): Promise<BoardPicture> {
    const size = Math.min(BOARD_PICTURE_MAX_SIZE, Math.max(16, Math.round(req.size ?? BOARD_PICTURE_MAX_SIZE)))
    const headless = refs.isHeadless?.() === true
    if (!req.viewport && !headless) return { ok: false, error: WINDOWED_FRAMING_REFUSAL }
    const bridge: GraphCommandBridge | null = refs.getBridge()
    if (!bridge) return { ok: false, error: "No board is mounted." }
    const graph = refs.getGraph()

    let bounds: ReturnType<typeof nodeBounds> = null
    if (!req.viewport) {
        const ids = req.nodeIds ?? []
        const known = new Set(graph.nodes.map(n => n.id))
        const unknown = ids.filter(id => !known.has(id))
        if (unknown.length > 0) return { ok: false, error: `No such node on this level: ${unknown.join(", ")}. magerie board lists them.` }
        bounds = nodeBounds(graph, ids)
    }
    const framing = req.viewport ? "viewport" : (req.nodeIds?.length ?? 0) > 0 ? "nodes" : "all"
    // An empty board has nothing to frame: the view as it is.
    if (!bounds) {
        const shot = captureBoard(size)
        return typeof shot === "string" ? { ok: false, error: shot } : { ok: true, ...shot, framing, nodes: 0 }
    }

    const saved = bridge.getViewport()
    // Headless only: the board without its chrome (the Action Bar, the
    // recorder), which would sit over the nodes. Hidden before framing, so
    // the fit uses the board without the titlebar inset.
    const chromeWas = refs.setBoardChromeHidden?.(true)
    try {
        if (chromeWas === false) await twoFrames()
        const { minX, minY, maxX, maxY } = bounds
        bridge.frameBounds({ minX, minY, maxX, maxY }, { animate: false })
        await twoFrames()
        const shot = captureBoard(size)
        return typeof shot === "string" ? { ok: false, error: shot } : { ok: true, ...shot, framing, nodes: bounds.count }
    } finally {
        bridge.setViewport({ x: saved.x, y: saved.y, scale: saved.scale })
        if (chromeWas === false) refs.setBoardChromeHidden?.(false)
    }
}

export const pictureBoardTool: ToolHandler = {
    definition: {
        name: "picture_board",
        title: "Picture of the Board",
        description:
            "A lossless PNG of the board itself: the nodes, wires and previews as a person would see them, without " +
            "the app's chrome. Default: every node on the level shown, framed. nodeIds: those nodes framed. viewport: " +
            "the view as it stands. Framing moves the view for a moment and puts it back, so it runs only in a " +
            "headless instance; in the windowed app only viewport: true is taken. Longest edge at most `size` " +
            `(default and most ${BOARD_PICTURE_MAX_SIZE}), never upscaled. Call wait first. picture is the one for a ` +
            "node's own output.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                nodeIds: { type: "array", items: { type: "string" }, description: "Frame these nodes. Omit for every node." },
                viewport: { type: "boolean", description: "The view as it stands, nothing moved. The only framing the windowed app takes." },
                size: { type: "number", description: `Longest edge in pixels, 16-${BOARD_PICTURE_MAX_SIZE}. Default ${BOARD_PICTURE_MAX_SIZE}.` },
                filePath: { type: "string", description: "Write the PNG here (an absolute path ending in .png) instead of returning it inline." },
            },
        },
        outputSchema: {
            type: "object",
            properties: {
                framing: { type: "string", enum: ["all", "nodes", "viewport"] },
                nodes: { type: "number", description: "Nodes framed (0 for viewport or an empty board)." },
                width: { type: "number" },
                height: { type: "number" },
                filePath: { type: "string", description: "Where the PNG went, with filePath." },
            },
        },
        annotations: { readOnlyHint: true },
    },

    async handle(args: Record<string, unknown>, ctx: MCPContext): Promise<ToolCallResult> {
        const windowId = resolveWindowId(args, ctx)
        const filePath = typeof args.filePath === "string" && args.filePath.length > 0 ? args.filePath : undefined
        if (filePath) {
            const check = access(filePath, "write", { extensions: ["png"] })
            if (!check.ok) return errorResult(check.error ?? "Path not allowed.")
        }
        const nodeIds = Array.isArray(args.nodeIds) ? args.nodeIds.filter((id): id is string => typeof id === "string") : undefined
        const size = typeof args.size === "number" && Number.isFinite(args.size) ? args.size : undefined
        const shot = await ctx.pictureBoard(windowId, { nodeIds, viewport: args.viewport === true, size })
        if (!shot.ok) return errorResult(shot.error)
        const facts: Record<string, unknown> = { framing: shot.framing, nodes: shot.nodes, width: shot.width, height: shot.height }
        if (filePath) {
            const written = magerie.fs.writeFileBuffer(filePath, shot.png.buffer.slice(shot.png.byteOffset, shot.png.byteOffset + shot.png.byteLength) as ArrayBuffer)
            if (!written.ok) return errorResult(`Could not write ${filePath}: ${written.error.message}`)
            return jsonResult({ ...facts, filePath })
        }
        return {
            content: [
                { type: "text", text: JSON.stringify(facts, null, 2) },
                { type: "image", data: magerie.crypto.base64Encode(shot.png), mimeType: "image/png" },
            ],
            structuredContent: facts,
        }
    },
}
