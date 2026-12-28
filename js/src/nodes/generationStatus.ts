import type { GenerationStatus } from "./types"
// The addon model nodes execute outside React (the pipeline's park/settle
// path), so they cannot setState their Run button. They report status
// through one app-registered sink, keyed by nodeId; the app
// (useGenerationStatuses) maps it onto each node's `genStatus` param.

/**
 * The UI sets it (plus a dirty mark) to request exactly one generation; the
 * executor consumes it. Instance state, not params: runtime-only, so a
 * reopened document never runs a model on load.
 */
export const GENERATE_STATE_KEY = "pendingGenerate"

/**
 * Set by the button-press handler when Run is pressed again mid-run; the
 * executor checks it when the run resolves and drops the result.
 * Runtime-only.
 */
export const CANCEL_GENERATE_STATE_KEY = "cancelGenerate"

type StatusSink = (nodeId: string, status: GenerationStatus, message?: string) => void
let statusSink: StatusSink | null = null

// The React sink is one render behind and encodes elapsed seconds into its
// string, so the press handler reads this synchronous mirror to decide
// generate vs cancel. Deleted on "idle".
const statusByNode = new Map<string, GenerationStatus>()

/** null clears it on unmount. */
export function setGenerationStatusSink(fn: StatusSink | null): void {
    statusSink = fn
}

/** No-op without a sink. */
export function notifyGenerationStatus(nodeId: string, status: GenerationStatus, message?: string): void {
    if (status === "idle") statusByNode.delete(nodeId)
    else statusByNode.set(nodeId, status)
    statusSink?.(nodeId, status, message)
}

/** Default "idle". */
export function getGenerationStatus(nodeId: string): GenerationStatus {
    return statusByNode.get(nodeId) ?? "idle"
}
