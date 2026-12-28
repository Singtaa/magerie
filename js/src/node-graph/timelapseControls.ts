// The History popover's timelapse controls, built by ONE function shared by
// both GraphNodeSlot render sites so they cannot drift. The row re-reads
// getTimelapseInfo after toggle / purge: those mutate native state with no
// React change. The narrow ctx type avoids a GraphNodeSlot import cycle.

import type React from "react"
import type { GraphNode } from "./types"
import type { NativeSessionEntry } from "./hooks/usePainting"
import type { BoardConfirmRequest } from "./graphNodeSlotCtx"
import { pendingTimelapseByteSize, discardPendingTimelapse, isTimelapseResuming } from "../canvas"
import type { ChangePhase } from "../utils"

/** "12.3 MB", "40 KB", "" for none. */
export function formatRecordingSize(byteSize: number): string {
    return byteSize >= 1024 * 1024
        ? `${(byteSize / (1024 * 1024)).toFixed(1)} MB`
        : byteSize > 0 ? `${Math.max(1, Math.round(byteSize / 1024))} KB` : ""
}

export function buildTimelapseControlProps(
    node: GraphNode,
    ctx: {
        onParamChange: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase, transient?: boolean) => void
        previewClock?: () => number
        getHistoryLimitNote?: (nodeId: string) => string | null
        /** Asks before a Purge (it has no undo); purges at once without. */
        confirm?: (request: BoardConfirmRequest) => void
    },
    nativeSessionsRef: React.MutableRefObject<Map<string, NativeSessionEntry>>,
) {
    const sessionOf = () => nativeSessionsRef.current?.get(node.id)?.session
    // A session's recording still on its way into it: the parked part counts.
    const sessionBytes = (s: NonNullable<ReturnType<typeof sessionOf>>) =>
        s.timelapseByteSize() + (isTimelapseResuming(node.id) ? pendingTimelapseByteSize(node.id) : 0)
    const recordingBytes = () => {
        const s = sessionOf()
        return s ? sessionBytes(s) : pendingTimelapseByteSize(node.id)
    }
    return {
        clock: ctx.previewClock,
        // Why history starts where it does.
        limitNote: ctx.getHistoryLimitNote?.(node.id) ?? null,
        getTimelapseInfo: () => {
            const s = sessionOf()
            const p = node.params as { timelapseRecording?: boolean; timelapseDabRecording?: boolean } | undefined
            if (s) {
                return {
                    recording: s.isTimelapseRecording(),
                    byteSize: sessionBytes(s),
                    // The live flag can lag the param only until the next
                    // arming; read the session as truth like `recording`.
                    dabRecording: s.isTimelapseDabCapture(),
                }
            }
            // No session yet: report the parked recording's stored size
            // (manifest + segments) so the popover doesn't call it gone.
            return {
                recording: p?.timelapseRecording !== false,
                byteSize: pendingTimelapseByteSize(node.id),
                dabRecording: p?.timelapseDabRecording === true,
            }
        },
        onToggleTimelapseRecording: (on: boolean) => {
            // Persist (transient: no undo step) AND flip the live session.
            ctx.onParamChange(node.id, "timelapseRecording", on, "commit", /*transient*/ true)
            const s = sessionOf()
            if (on) {
                s?.startTimelapseRecording()
                // Stop() paused both; the dab flag survives on the recorder.
                const p = node.params as { timelapseDabRecording?: boolean } | undefined
                if (p?.timelapseDabRecording === true) s?.setTimelapseDabCapture(true)
            } else {
                s?.stopTimelapseRecording()
            }
        },
        onToggleTimelapseDabRecording: (on: boolean) => {
            ctx.onParamChange(node.id, "timelapseDabRecording", on, "commit", /*transient*/ true)
            sessionOf()?.setTimelapseDabCapture(on)
        },
        // Purge has no undo (it frees the space), so the board asks first.
        onPurgeTimelapse: (done: () => void) => {
            const purge = () => {
                const s = sessionOf()
                if (s) s.purgeTimelapse()
                // Tombstones the node so the next save deletes the asset too.
                else discardPendingTimelapse(node.id)
                done()
            }
            if (!ctx.confirm) return purge()
            const size = formatRecordingSize(recordingBytes())
            ctx.confirm({
                title: "Purge recording?",
                message: `Deletes this canvas's whole timelapse recording${size ? ` (${size})` : ""}. This can't be undone.`,
                confirmLabel: "Purge",
                destructive: true,
                onConfirm: purge,
            })
        },
    }
}
