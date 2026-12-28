// The Timelapse node's Render. Never drives the pipeline or playback time:
// frames come from the source Image node's recording log, or for
// recording-off sessions its undo stack, all READ-ONLY (the undo cursor never
// moves). The picked length IS the video length (frame-rounded); the hold is
// carved out of the total, capped at 25%.

import { useCallback } from "react"
import { generateGuid } from "../graph-model"
import { getPaintSession, getPendingTimelapse, getPendingTimelapseSource, createNativeStrokeSession, settleTimelapseResume } from "../canvas"
import type { NativeStrokeSession } from "../canvas"
import { embedGeneratedFileAsync } from "./embedFileToHandle"
import { resolveBakeTarget } from "./bakeTarget"
import { EMBED_TOO_LARGE, exportPassedEmbedCeiling, bakeFailMessage } from "./embedCeiling"
import { ENCODER_STOPPED, waitForFrameExportRoom } from "./frameExportRoom"
import { bakeFit } from "./bakeFit"
import { planTimelapseFrames, planTimelapseFramesAsDrawn, hasTimelapseTiming, timelapseSource, TIMELAPSE_FPS } from "../video"
import type { VideoTimelapseParams, TimelapsePacing } from "../video"
import type { UseTimelapseBakeOptions, UseTimelapseBakeResult } from "./types"
import { boardNow, forkTake, jobTurn } from "../determinism"

/** The session a Render reads, and the replay host it made for it. */
interface BakeSource {
    session: NativeStrokeSession | undefined
    scratchHost: NativeStrokeSession | null
}

/**
 * The session whose recording a Render reads, once all of it is there. A
 * recording on its way off the main thread is waited for, a tick at a time
 * under a progress the person can cancel (null then), never read here: a
 * parked one coming into its live session, or, with no session (they are
 * lazy, so none after a reopen until the first stroke), one the Render brings
 * into a throwaway host of its own. Replay allocates at each event's recorded
 * dims, so the host's size is irrelevant, and the recording STAYS parked, so
 * the next real session resumes the log. Only a recording whose copy failed
 * is read here, as before.
 */
function bakeSource(imageNodeId: string): BakeSource | Promise<BakeSource | null> {
    const session = getPaintSession(imageNodeId)
    if (session) {
        const live = (): BakeSource => {
            settleTimelapseResume(imageNodeId, session)
            return { session, scratchHost: null }
        }
        if (session.timelapseResumeState() !== "running") return live()
        return untilLanded(session).then(ok => ok ? live() : null)
    }
    const parked = getPendingTimelapseSource(imageNodeId)
    const host = parked?.resume ? createNativeStrokeSession(8, 8) : null
    const resumed = host ? parked!.resume!(host) : false
    if (resumed === "done") return { session: host!, scratchHost: host }
    if (resumed !== "running") {
        host?.release()
        return loadInline(imageNodeId)
    }
    return untilLanded(host!).then(ok => {
        if (ok && host!.timelapseResumeState() === "done") return { session: host!, scratchHost: host }
        host!.release()
        return ok ? loadInline(imageNodeId) : null
    })
}

/** The parked recording loaded here, for one that cannot come off the main
 *  thread (no document file, a copy that failed). */
function loadInline(imageNodeId: string): BakeSource {
    const bytes = getPendingTimelapse(imageNodeId)
    const host = bytes ? createNativeStrokeSession(8, 8) : null
    if (host && host.loadTimelapse(bytes!)) return { session: host, scratchHost: host }
    host?.release()
    return { session: undefined, scratchHost: null }
}

/** True once `session`'s recording is no longer on its way; false when the
 *  person cancels the wait. */
async function untilLanded(session: NativeStrokeSession): Promise<boolean> {
    const progressId = magerie.progress.start("Loading the recording")
    try {
        while (session.timelapseResumeState() === "running") {
            if (magerie.progress.isCancelled(progressId)) return false
            await new Promise<void>(r => setTimeout(r, 16))
        }
        return true
    } finally {
        magerie.progress.clear(progressId)
    }
}

export function useTimelapseBake(options: UseTimelapseBakeOptions): UseTimelapseBakeResult {
    const { graphRef, dispatchGraphActionRef, docHandleRef, subgraphPathRef } = options

    const handleTimelapseBakeFromNode = useCallback((nodeId: string, graphPath?: string[]) => {
        if (!magerie.video.capabilities().export) {
            magerie.dialog.showAlert({
                title: "Render Not Available",
                message: "Video render is not available on this system.",
                buttons: ["OK"],
            }, () => {})
            return
        }
        // Inside a Subgraph too (#874): the source Image is on the node's own
        // level, and its paint history is by id.
        const target = resolveBakeTarget(nodeId, graphRef, dispatchGraphActionRef, graphPath, subgraphPathRef)
        if (!target) return
        const { graph, leftLevel, stopForLevel } = target
        const node = graph.nodes.find(n => n.id === nodeId)!
        const params = node.params as unknown as VideoTimelapseParams

        // Instances share their source's history: follow instanceOf.
        const conn = graph.connections.find(c => c.toNodeId === nodeId && c.toPortId.includes("in-image"))
        const upstream = conn ? graph.nodes.find(n => n.id === conn.fromNodeId) : undefined
        if (!upstream || upstream.type !== "image") {
            magerie.dialog.showAlert({ title: "Nothing to Render", message: "Connect an Image node (a canvas) to make a timelapse of its paint history.", buttons: ["OK"] }, () => {})
            return
        }
        const imageNodeId = upstream.instanceOf || upstream.id
        const render = ({ session, scratchHost: host }: BakeSource): void => {
            let scratchHost = host
            const releaseScratchHost = () => {
                scratchHost?.release()
                scratchHost = null
            }
            const historySize = session?.historySize() ?? 0
            // A STALE log (paused, then the canvas changed) still bakes whole and
            // ends with a jump-cut to the current canvas, the jump the next
            // re-enable makes. The jump is the live composite, not a log event.
            const recFrames = session?.timelapseFrameCount() ?? 0
            const recStale = session?.timelapseIsStale() ?? false
            const historyCursor = session?.historyCursor() ?? 0
            const historyTopSerial = session?.historyTopSerial() ?? 0
            const source = timelapseSource({
                recFrames, recBytes: session?.timelapseByteSize() ?? 0, recStale,
                historySize, historyCursor, historyTopSerial,
            })
            const { useRecording, bridge, lastState, key: historyHash } = source
            if (!session || lastState === 0) {
                releaseScratchHost()
                magerie.dialog.showAlert({ title: "No Paint History", message: "Draw on the Image node first - the timelapse plays back its paint history.", buttons: ["OK"] }, () => {})
                return
            }

            const targetDurationSec = Math.max(1, params?.targetDurationSec ?? 30)
            const holdLastSec = Math.max(0, params?.holdLastSec ?? 2)
            // Ascending states, so one history walk serves them in O(depth)
            // restores; renderHistoryFrame per state is ~depth^2 / 2 (a minute at
            // 2048^2, depth 300). It stays the fallback for a state the walk
            // can't serve (""). endWalk runs on every exit; it also frees a
            // recording replay's full-canvas scratch (#845).
            let walkOpen = !useRecording && session.beginHistoryWalk()
            const endWalk = () => {
                if (walkOpen) session.endHistoryWalk()
                walkOpen = false
                if (useRecording) session.endTimelapseReplay()
            }
            const renderState = (i: number) =>
                useRecording
                    ? (bridge && i === recFrames ? session.compositeTextureId : session.renderTimelapseFrame(i))
                    : (walkOpen ? session.historyWalkFrame(i) : "") || session.renderHistoryFrame(i)
            const stateShapeChanged = () =>
                useRecording
                    ? session.timelapseFrameCount() !== recFrames
                        || (bridge && (session.historySize() !== historySize || session.historyCursor() !== historyCursor))
                    : session.historySize() !== historySize || session.historyCursor() !== historyCursor
                        || session.historyTopSerial() !== historyTopSerial
            // As-drawn: the recording's timestamps drive the clock (pauses over
            // maxGapSec trimmed). Without timing (undo stack, v1 recordings) it
            // falls back to fit; bakePacing records what actually baked.
            const maxGapSec = Math.max(0.1, params?.maxGapSec ?? 3)
            const eventTimes = useRecording ? session.timelapseEventTimesMs() : []
            // The jump-cut lands one full pause after the last event.
            if (bridge && eventTimes.length > 0) eventTimes.push(eventTimes[eventTimes.length - 1] + Math.round(maxGapSec * 1000))
            const pacing: TimelapsePacing =
                params?.pacing === "asDrawn" && useRecording && hasTimelapseTiming(eventTimes)
                    ? "asDrawn" : "fit"
            const indices = pacing === "asDrawn"
                // The ARRAY's length (+1 for a bridge), so every index is valid.
                ? planTimelapseFramesAsDrawn(eventTimes, maxGapSec, holdLastSec)
                : planTimelapseFrames(lastState, targetDurationSec, holdLastSec)
            const fps = TIMELAPSE_FPS
            const frameCount = indices.length
            const durationSec = frameCount / fps
            // A long Fit timelapse is mostly repeats (4 h = 432k frames over ~2k
            // states): each state renders ONCE and covers its run.
            const runs: Array<{ state: number; frames: number }> = []
            for (const state of indices) {
                const last = runs[runs.length - 1]
                if (last && last.state === state) last.frames++
                else runs.push({ state, frames: 1 })
            }

            const first = renderState(indices[0])
            const firstSize = first ? magerie.gpu?.getTextureSize(first) : null
            if (!first || !firstSize) {
                endWalk()
                releaseScratchHost()
                magerie.dialog.showAlert({ title: "Render Failed", message: "Could not read the canvas history.", buttons: ["OK"] }, () => {})
                return
            }
            // The size the piece ENDS at (#845): every plan ends on the canvas
            // (the cursor, or a recording up to it), so a resize part-way never
            // crops the finished picture. H.264 needs EVEN dims, floored at 48:
            // a canvas under it scales up, as there is no matte to clear a
            // margin. Frames from before a resize scale alike, then crop/pad.
            const endSize = magerie.gpu?.getTextureSize(session.compositeTextureId) ?? firstSize
            const writer = bakeFit(endSize.width, endSize.height, false)
            const { w, h } = writer

            const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-timelapse")
            magerie.fs.mkdir(dir, true)
            const outPath = magerie.fs.join(dir, `${nodeId}-${Date.now()}.mp4`)
            const exportId = magerie.video.createFrameExport(outPath, w, h, fps)
            if (!exportId) {
                endWalk()
                releaseScratchHost()
                magerie.dialog.showAlert({ title: "Render Failed", message: "Could not start the video writer.", buttons: ["OK"] }, () => {})
                return
            }

            // setTimeout(0) lands on the next tick, so the UI paints and Cancel
            // stays live; ~48 ms of work per yield, so tick latency doesn't
            // dominate.
            const yieldFrame = () => new Promise<void>(r => setTimeout(r, 0))
            const YIELD_BUDGET_MS = 48
            let lastYield = Date.now()
            // A turn per run, just before it reads what input changes, and
            // one at the finish: a replay meets an edit where its take did.
            const bake = forkTake("bake")

            void (async () => {
                const progressId = magerie.progress.start("Rendering timelapse", frameCount)
                // For "wrong plan" reports.
                console.log(`[timelapse-bake] ${nodeId}: history=${historyHash} pacing=${pacing} frames=${frameCount} fps=${fps} ${w}x${h}`)
                let cancelled = false
                let leftMidway = false
                let failStep = ""
                let framesDone = 0
                try {
                    for (let i = 0; i < runs.length; i++) {
                        const room = await waitForFrameExportRoom([exportId], () => magerie.progress.isCancelled(progressId))
                        if (room === "cancelled") { cancelled = true; break }
                        if (room === "stopped") { failStep = ENCODER_STOPPED; break }
                        const turn = jobTurn(bake, i)
                        if (turn) await turn
                        if (magerie.progress.isCancelled(progressId)) { cancelled = true; break }
                        if (leftLevel()) { leftMidway = true; break }
                        // Painting or undoing mid-bake (it yields) shifts the
                        // states under the walk: abort.
                        if (stateShapeChanged()) {
                            failStep = "canvas history changed during the render"
                            break
                        }
                        const { state, frames } = runs[i]
                        const tex = renderState(state)
                        if (!tex) { failStep = `history frame ${state} could not be rendered`; break }
                        const fitted = writer.fit(tex)
                        if (!fitted) { failStep = "a frame did not scale"; break }
                        const appendedOk = magerie.video.appendFrameExport(exportId, fitted, frames)
                        if (fitted !== tex) magerie.gpu?.releaseTexture(fitted)
                        if (!appendedOk) {
                            failStep = `frame append (${w}x${h})`
                            break
                        }
                        if (exportPassedEmbedCeiling(exportId)) { failStep = EMBED_TOO_LARGE; break }
                        framesDone += frames
                        magerie.progress.update(progressId, framesDone)
                        if (i === 0 || Date.now() - lastYield >= YIELD_BUDGET_MS) {
                            await yieldFrame()
                            lastYield = Date.now()
                        }
                    }
                } finally {
                    // The writer read each frame as appended.
                    endWalk()
                }

                if (cancelled || leftMidway || failStep) {
                    magerie.video.cancelFrameExport(exportId)
                    releaseScratchHost()
                    if (leftMidway) stopForLevel(progressId)
                    else if (cancelled) magerie.progress.clear(progressId)
                    else magerie.progress.fail(progressId, bakeFailMessage("Render failed", failStep))
                    return
                }

                magerie.video.finishFrameExport(exportId, async (writtenPath: string) => {
                    const finished = jobTurn(bake, runs.length)
                    if (finished) await finished
                    releaseScratchHost()
                    if (!writtenPath) { magerie.progress.fail(progressId, "Render failed"); return }
                    // The document keeps a copy (staged), so the temp file goes
                    // whatever happens next (#845).
                    const dropTemp = () => { magerie.fs.delete(writtenPath) }
                    // Before embedding, so a Render whose level was left embeds nothing.
                    if (leftLevel()) { dropTemp(); stopForLevel(progressId); return }
                    const assetRef = await bake(() => embedGeneratedFileAsync(docHandleRef.current, writtenPath))
                    dropTemp()
                    if (!assetRef) { magerie.progress.fail(progressId, "Could not embed the video"); return }
                    // NODE-STABLE, so placed Timeline clips resolve to the new asset.
                    const guid = params.sourceGuid || bake(generateGuid)
                    const baked = {
                        assetRef,
                        sourceGuid: guid,
                        width: w,
                        height: h,
                        bakeDurationSec: durationSec,
                        bakeFps: fps,
                        bakeFrameCount: frameCount,
                        bakePacing: pacing,
                        bakeMaxGapSec: pacing === "asDrawn" ? maxGapSec : 0,
                        bakeUpstreamId: upstream.id,
                        bakeHistoryHash: historyHash,
                        lastBakeAt: boardNow(),
                    }
                    if (target.persist(baked, { progressId, label: `Render ${node.label ?? "Timelapse"}` })) magerie.progress.done(progressId)
                })
            })().catch((e) => {
                releaseScratchHost()
                console.log(`[timelapse-bake] error: ${e instanceof Error ? e.message : String(e)}`)
            })
        }
        // The recording may be on its way off the main thread: the Render
        // waits for it rather than read it here.
        const source = bakeSource(imageNodeId)
        if (source instanceof Promise) void source.then(ready => { if (ready) render(ready) })
        else render(source)
    }, [graphRef, dispatchGraphActionRef, docHandleRef, subgraphPathRef])

    return { handleTimelapseBakeFromNode }
}
