// changes: what happened on the board since a point, step by step, who did
// it (the person or an agent), and for a graph step each field it changed
// with the old and new value. For an agent working beside a person: "what
// did they change" without diffing the whole board. Each answer's `cursor`
// is the newest step's id; passing it back as `since` reads only what came
// after it, and `wait` holds the answer until the person does something.

import type { HistoryFlip, HistoryStep, MCPContext, StepChange, ToolCallResult, ToolHandler } from "./types"
import { errorResult, jsonResult, resolveWindowId } from "./toolResults"
import { diffStep } from "./graphDiff"

/** At most this many steps an answer; the oldest past it are left out. */
const MAX_STEPS = 500
/** The longest wait: an agent's tool call is cut near 60 s, a shell's at 50. */
const MAX_WAIT_S = 45
/** A wait answers once the board has been still this long after a step, so
 *  a burst (an undo of several steps, a quick run of edits) comes as one. */
const QUIET_MS = 600

interface StepRow {
    id: string
    by: "agent" | "person"
    label: string
    /** The node a node-scoped step belongs to (a mesh edit, a stroke). */
    node?: { id: string; type: string; name: string }
    at: string
    undone?: true
    /** A graph step's fields, old and new. */
    changes?: StepChange[]
    /** Rows past the cap, left out. */
    more?: number
}

function nodeOf(ctx: MCPContext, windowId: string, scope: string): StepRow["node"] | undefined {
    if (!scope.startsWith("node:")) return undefined
    const id = scope.slice(5)
    const snap = ctx.getNodeSnapshot(windowId, id)
    return { id, type: snap?.type ?? "removed", name: snap?.label ?? "" }
}

interface Ask { windowId: string; since: string; by?: "agent" | "person" }

interface Answer { steps: StepRow[]; flips?: unknown[]; note?: string; [key: string]: unknown }

function answer(ctx: MCPContext, all: HistoryStep[], ask: Ask, extra: Record<string, unknown> = {}): Answer {
    const { windowId, since } = ask
    let from = 0
    let sinceFound = true
    if (since) {
        const at = all.findIndex(s => s.id === since)
        if (at >= 0) from = at + 1
        else sinceFound = false
    }
    let steps = all.slice(from)
    if (ask.by) steps = steps.filter(s => s.by === ask.by)
    const dropped = Math.max(0, steps.length - MAX_STEPS)
    if (dropped > 0) steps = steps.slice(dropped)
    const rows: StepRow[] = steps.map(s => {
        const node = nodeOf(ctx, windowId, s.scope)
        const diff = diffStep(s.graphs)
        return {
            id: s.id, by: s.by, label: s.label,
            ...(node ? { node } : {}),
            at: new Date(s.at).toISOString(),
            ...(s.undone ? { undone: true as const } : {}),
            ...(diff ? { changes: diff.changes, ...(diff.more ? { more: diff.more } : {}) } : {}),
        }
    })
    // Undos and redos of steps from before `since`: a step listed above shows
    // its state in `undone`.
    let flips: HistoryFlip[] = []
    if (since && sinceFound) {
        const listed = new Set(all.slice(from).map(s => s.id))
        flips = (ctx.historyFlips?.(since) ?? []).filter(f => !listed.has(f.id) && (!ask.by || f.by === ask.by))
    }
    const meshIds = new Set<string>()
    for (const r of rows) if (r.node?.type === "mesh") meshIds.add(r.node.id)
    const meshes = [...meshIds].map(nodeId => {
        const m = ctx.readMesh(windowId, nodeId)
        if ("error" in m) return { nodeId, error: m.error }
        return {
            nodeId, vertices: m.vertices, faces: m.faces, triangles: m.triangles, hash: m.hash,
            selected: { verts: m.selected.verts.length, edges: m.selected.edges.length, faces: m.selected.faces.length },
            // Its submeshes: how the person names what they mean.
            parts: (m.parts ?? []).map(p => ({ part: p.part, name: p.name, faces: p.faces, ...(p.visible ? {} : { hidden: true }) })),
        }
    })
    return {
        cursor: all.length > 0 ? all[all.length - 1].id : since,
        steps: rows,
        ...(flips.length > 0 ? { flips: flips.map(f => ({ ...f, at: new Date(f.at).toISOString() })) } : {}),
        meshes,
        ...(dropped > 0 ? { dropped } : {}),
        ...extra,
        ...(sinceFound ? {} : { note: `No step ${since} is in the history now (evicted, or another document): the whole history is listed.` }),
    }
}

export const changesTool: ToolHandler = {
    definition: {
        name: "changes",
        title: "What Changed on the Board",
        description:
            "The board's history since a point: each step's label (\"Move Nodes\", \"Delete Faces\"), who made it (by: person, or agent for a step an agent's tool call made), " +
            "the node a node's own step belongs to (a mesh edit, a stroke), its time, and undone when it is on the redo side now. " +
            "A graph step lists `changes`, each field it changed: { node, type, name, field, old, new }, field \"params.<key>\" for a parameter, \"position\", \"size\", \"name\", \"added\" / \"removed\" for a whole node, \"wire\" for a connection (\"from.port -> to.port\"); graphPath for a node inside a Subgraph; a large value is named by its kind and size. " +
            "`cursor` is the newest step's id: pass it back as `since` to read only what came after; then `flips` lists undos and redos of older steps, and by whom. " +
            "`wait` (seconds, up to 45): when nothing came after `since` yet, hold the answer until the person (or `by`) makes a step, undo or redo, then answer once the board is still; at the limit it answers with no steps and timedOut. Call it again with the new cursor to keep following. " +
            "`meshes`: each Mesh node a listed step edited, as it is now (vertices, faces, triangles, hash, the selection's counts, its parts: each submesh's number, name and face count); magerie://window/<w>/mesh/<node>?full reads every face with its part. " +
            "Use it beside a person: after building, read what they changed by hand, then build on it.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                since: { type: "string", description: "A cursor from an earlier answer: only the steps after it. Omit for the whole history." },
                by: { type: "string", enum: ["person", "agent"], description: "Only that one's steps. Omit for both." },
                wait: { type: "number", minimum: 0, maximum: MAX_WAIT_S, description: "Seconds to wait for the next step when nothing came after since yet (0-45). Omit to answer at once." },
            },
        },
        annotations: { readOnlyHint: true },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult | Promise<ToolCallResult> {
        const windowId = resolveWindowId(args, ctx)
        if (args.since !== undefined && typeof args.since !== "string") return errorResult("since is a cursor string from an earlier answer.")
        if (args.by !== undefined && args.by !== "person" && args.by !== "agent") return errorResult("by is \"person\" or \"agent\".")
        if (args.wait !== undefined && (typeof args.wait !== "number" || !(args.wait >= 0) || args.wait > MAX_WAIT_S)) {
            return errorResult(`wait is seconds from 0 to ${MAX_WAIT_S}; to follow longer, call again with the new cursor.`)
        }
        const read = (): HistoryStep[] | null => ctx.historySteps?.() ?? null
        const all = read()
        if (!all) return errorResult("This board has no history to read (no document open).")
        const ask: Ask = { windowId, since: typeof args.since === "string" ? args.since : "", ...(args.by ? { by: args.by as Ask["by"] } : {}) }
        const now = answer(ctx, all, ask)
        const waitMs = typeof args.wait === "number" ? args.wait * 1000 : 0
        const watch = ctx.watchHistory
        if (waitMs <= 0 || !watch || now.steps.length > 0 || (now.flips?.length ?? 0) > 0 || now.note) return jsonResult(now)
        return new Promise<ToolCallResult>(resolve => {
            let quiet: ReturnType<typeof setTimeout> | null = null
            let heard = false
            const done = () => {
                unwatch()
                if (quiet) clearTimeout(quiet)
                clearTimeout(limit)
                resolve(jsonResult(answer(ctx, read() ?? all, ask, heard ? {} : { timedOut: true })))
            }
            const unwatch = watch((by) => {
                if (ask.by && by !== ask.by) return
                heard = true
                if (quiet) clearTimeout(quiet)
                quiet = setTimeout(done, QUIET_MS)
            })
            const limit = setTimeout(done, waitMs)
        })
    },
}
