/**
 * The `wait` tool's loop (docs/design/headless.md section 5): return once the
 * board has caught up with what an agent asked of it. Busy is anything that
 * will still change an output or a file: the pipeline (a request waiting out
 * its debounce, a slice running, a node executing or parked on async work, a
 * read that failed for now and will be retried),
 * a long job (a video export, a render or bake, a proxy, an add-on download)
 * and a paint call still drawing.
 *
 * Idle has to hold for `quietMs` in a row, not one poll: a change an agent
 * just made can reach the scheduler a frame later, and a settle can start the
 * next node a frame after that.
 */

import type { WaitIdleResult, ToolHandler, ToolCallResult, MCPContext } from "./types"
import { jsonResult, errorResult, resolveWindowId } from "./toolResults"

/** One look at everything that may be busy: a label for each thing still
 *  working ("node blur1 executing", "video export"), empty when idle. */
export type BusyProbe = () => string[]

export interface WaitIdleOptions {
    probe: BusyProbe
    timeoutMs: number
    /** Idle must hold this long, in a row. */
    quietMs?: number
    pollMs?: number
    now?: () => number
    sleep?: (ms: number) => Promise<void>
}

const WAIT_QUIET_MS = 200
const WAIT_POLL_MS = 25

export async function waitUntilIdle(options: WaitIdleOptions): Promise<WaitIdleResult> {
    const now = options.now ?? Date.now
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
    const quietMs = options.quietMs ?? WAIT_QUIET_MS
    const pollMs = options.pollMs ?? WAIT_POLL_MS
    const started = now()
    const seen = new Set<string>()
    let quietSince: number | undefined
    for (;;) {
        const busy = options.probe()
        for (const b of busy) seen.add(b)
        const t = now()
        if (busy.length === 0) {
            if (quietSince === undefined) quietSince = t
            if (t - quietSince >= quietMs) {
                return { idle: true, waitedMs: t - started, waitedOn: [...seen], stillBusy: [] }
            }
        } else {
            quietSince = undefined
        }
        if (t - started >= options.timeoutMs) {
            return { idle: false, waitedMs: t - started, waitedOn: [...seen], stillBusy: busy }
        }
        await sleep(pollMs)
    }
}

/** The pipeline's part of a probe. */
export function pipelineBusy(
    activity: { scheduled: boolean; running: boolean } | undefined,
    executingNodes: Iterable<string>,
    retryingNodes: Iterable<string> = [],
): string[] {
    const out: string[] = []
    if (activity?.running) out.push("pipeline slice running")
    if (activity?.scheduled) out.push("pipeline pass scheduled")
    for (const id of executingNodes) out.push(`node ${id} executing`)
    for (const id of retryingNodes) out.push(`node ${id} retrying a read`)
    return out
}

/** The long jobs' part: "video export", or "render x2". */
export function longJobsBusy(jobs: ReadonlyArray<{ kind: string; count: number }>): string[] {
    return jobs.filter(j => j.count > 0).map(j => j.count > 1 ? `${j.kind} x${j.count}` : j.kind)
}

/** wait's default and longest timeout: under the CLI's own 1800 s call limit. */
const WAIT_DEFAULT_SECONDS = 120
const WAIT_MAX_SECONDS = 1700

export const waitTool: ToolHandler = {
    definition: {
        name: "wait",
        title: "Wait Until the Board Is Done",
        description:
            "Return once the board has caught up: the pipeline has run every change (no pass scheduled, no node " +
            "executing or waiting on async work), no long job is running (a video export, a render or bake, a proxy, " +
            "an add-on download) and no paint call is drawing; quiet for 200 ms in a row. Call it after edits and " +
            "before picture, export_image or save_document, instead of sleeping. Returns how long it waited, what it " +
            "waited on, and the nodes left with errors. Past timeoutSeconds it fails, naming what was still busy. A playing " +
            "timeline is not busy, since playback never finishes: pause it or seek first when you need one frame.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                timeoutSeconds: { type: "number", description: `Give up after this long, 1-${WAIT_MAX_SECONDS}. Default ${WAIT_DEFAULT_SECONDS}.` },
            },
        },
        outputSchema: {
            type: "object",
            properties: {
                idle: { type: "boolean" },
                waitedMs: { type: "number" },
                waitedOn: { type: "array", items: { type: "string" }, description: "What was busy during the wait, e.g. \"node blur1 executing\", \"video export\"." },
                errors: { type: "object", description: "Node id to error message, for nodes that failed." },
            },
            required: ["idle", "waitedMs", "waitedOn", "errors"],
        },
        annotations: { readOnlyHint: true, destructiveHint: false },
    },

    async handle(args: Record<string, unknown>, ctx: MCPContext): Promise<ToolCallResult> {
        const windowId = resolveWindowId(args, ctx)
        let seconds = WAIT_DEFAULT_SECONDS
        if (args.timeoutSeconds !== undefined) {
            if (typeof args.timeoutSeconds !== "number" || !Number.isFinite(args.timeoutSeconds) || args.timeoutSeconds < 1 || args.timeoutSeconds > WAIT_MAX_SECONDS) {
                return errorResult(`timeoutSeconds must be a number from 1 to ${WAIT_MAX_SECONDS}.`)
            }
            seconds = args.timeoutSeconds
        }
        const out = await ctx.waitIdle(windowId, seconds * 1000)
        if (!out.success || !out.result) return errorResult(out.error ?? "Wait failed.")
        const { idle, waitedMs, waitedOn, stillBusy, errors } = out.result
        if (!idle) {
            return errorResult(`Still busy after ${Math.round(waitedMs / 1000)} s: ${stillBusy.join(", ")}. Call wait again to keep waiting, or read the board to see what is running.`)
        }
        return jsonResult({ idle, waitedMs, waitedOn, errors })
    },
}
