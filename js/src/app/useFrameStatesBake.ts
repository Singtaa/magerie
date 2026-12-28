// The Frame States panel's Render Video: the engine clock over the state
// SCHEDULE, through the evaluator Play and the preview use (bake == preview).
// A background that is not opaque bakes the two-stream alpha pair, so the
// Frame composites over the lanes below instead of as a black box. The
// persists are transient + dirties, so an async encoder callback never lands
// history entries mid undo run.

import { useCallback } from "react"
import type { MutableRefObject } from "react"
import { generateGuid } from "../graph-model"
import { resetJavaScriptArmingForStop, signingPortId } from "../nodes"
import { computeFrameStatesContentHash, computeFrameUpstreamHash } from "../node-graph"
import { frameAnimationDuration, frameAnimationMode, frameIsAnimated } from "../pipeline-core"
import { embedGeneratedFileAsync } from "./embedFileToHandle"
import { EMBED_TOO_LARGE, exportPassedEmbedCeiling, bakeFailMessage } from "./embedCeiling"
import { ENCODER_STOPPED, waitForFrameExportRoom } from "./frameExportRoom"
import { bakeFit } from "./bakeFit"
import { frameBakesAlpha } from "../nodes/io/vectorFrame"
import type { VectorFrameParams } from "../node-types"
import type { NativePipelineEngine, PlaybackStore, ImageHandle } from "../pipeline"
import type { Graph, NodeGraphAction } from "../node-graph"
import type { DocumentHandle } from "../document"
import { boardNow, forkTake, jobTurn } from "../determinism"

const FRAME_BAKE_FPS = 30

export interface UseFrameStatesBakeOptions {
    pipelineEngine: NativePipelineEngine
    playbackStore: PlaybackStore
    graphRef: MutableRefObject<Graph>
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    docHandleRef: MutableRefObject<DocumentHandle | null>
    isPlayingRef: MutableRefObject<boolean>
    pauseRef: MutableRefObject<() => void>
    playRef: MutableRefObject<() => void>
}

export function useFrameStatesBake(options: UseFrameStatesBakeOptions) {
    const { pipelineEngine, playbackStore, graphRef, dispatchGraphActionRef, docHandleRef, isPlayingRef, pauseRef, playRef } = options

    const handleFrameStatesBakeFromNode = useCallback((nodeId: string) => {
        if (!magerie.video.capabilities().export) {
            magerie.dialog.showAlert({
                title: "Render Not Available",
                message: "Video render is not available on this system.",
                buttons: ["OK"],
            }, () => {})
            return
        }
        const graph = graphRef.current
        const node = graph.nodes.find(n => n.id === nodeId)
        if (!node || node.type !== "vectorFrame") return
        const params = (node.params ?? {}) as unknown as VectorFrameParams
        if (!frameIsAnimated(params)) {
            const message = frameAnimationMode(params) === "keyframes" ? "Add a key first." : "Add a second state first."
            magerie.dialog.showAlert({ title: "Nothing to Render", message, buttons: ["OK"] }, () => {})
            return
        }
        const durationSec = Math.max(0.1, frameAnimationDuration(params))
        const fps = FRAME_BAKE_FPS
        // BEFORE the bake: the stale cue.
        const bakeRevision = computeFrameStatesContentHash(
            node,
            graph.annotations?.paths ?? [],
            graph.annotations?.groups ?? [],
            graph.annotations?.images ?? [],
            graph.annotations?.texts ?? [],
            computeFrameUpstreamHash(nodeId, graph.nodes, graph.connections, graph.annotations?.images, signingPortId),
        )
        const engine = pipelineEngine

        const stepAndRead = async (t: number): Promise<ImageHandle | null> => {
            engine.setTime(t)
            engine.invalidateTimeNodes()
            await engine.execute()
            const out = engine.getNodeOutput(nodeId, "out-image")
            return out && out.type === "image" ? out.handle : null
        }

        // Batched real ticks (see useVideoRender).
        const yieldFrame = () => new Promise<void>(r => setTimeout(r, 0))
        const YIELD_BUDGET_MS = 48
        let lastYield = Date.now()

        const frozenTime = playbackStore.getSnapshot().currentTime
        const wasPlaying = !!isPlayingRef.current
        if (wasPlaying) pauseRef.current?.()
        const restore = async () => {
            engine.setIsPlaying(false)
            engine.setFixedStepDt(null)
            await stepAndRead(frozenTime)
            resetJavaScriptArmingForStop()
            if (wasPlaying) playRef.current?.()
        }

        // A turn per frame read and one at the finish: a replay meets an
        // edit at the frame its take did (Record Mode).
        const bake = forkTake("bake")

        void (async () => {
            // Deterministic run from t=0.
            resetJavaScriptArmingForStop()
            engine.setFixedStepDt(1 / fps)
            engine.setIsPlaying(true)
            const firstTurn = jobTurn(bake, 0)
            if (firstTurn) await firstTurn
            const first = await stepAndRead(0)
            if (!first) {
                await restore()
                magerie.dialog.showAlert({ title: "Nothing to Render", message: "The frame produced no image.", buttons: ["OK"] }, () => {})
                return
            }
            const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-frame-states")
            magerie.fs.mkdir(dir, true)
            const stamp = Date.now()
            const outPath = magerie.fs.join(dir, `${nodeId}-${stamp}.mp4`)
            const alpha = frameBakesAlpha(params)
            // H.264: even, floored at 48; under it, padded with alpha, else scaled.
            const writer = bakeFit(first.width, first.height, alpha)
            const { w, h } = writer
            const mattePath = alpha ? magerie.fs.join(dir, `${nodeId}-${stamp}-matte.mp4`) : ""
            const exportId = magerie.video.createFrameExport(outPath, w, h, fps)
            const matteExportId = alpha ? magerie.video.createFrameExport(mattePath, w, h, fps) : ""
            if (!exportId || (alpha && !matteExportId)) {
                if (exportId) magerie.video.cancelFrameExport(exportId)
                if (matteExportId) magerie.video.cancelFrameExport(matteExportId)
                await restore()
                magerie.dialog.showAlert({ title: "Render Failed", message: "Could not start the video writer.", buttons: ["OK"] }, () => {})
                return
            }

            const frameCount = Math.max(1, Math.round(durationSec * fps))
            const progressId = magerie.progress.start("Rendering states", frameCount)
            let cancelled = false
            let appendFailed = false
            let tooLarge = false
            let encoderStopped = false
            for (let i = 0; i < frameCount; i++) {
                // Room before a frame is read, as its handle is used at once
                // (the first was read already, for an empty queue).
                if (i > 0) {
                    const room = await waitForFrameExportRoom([exportId, matteExportId], () => magerie.progress.isCancelled(progressId))
                    if (room === "cancelled") { cancelled = true; break }
                    if (room === "stopped") { encoderStopped = true; break }
                    const turn = jobTurn(bake, i)
                    if (turn) await turn
                }
                if (magerie.progress.isCancelled(progressId)) { cancelled = true; break }
                const handle = i === 0 ? first : await stepAndRead(i / fps)
                if (handle && handle.isGPU) {
                    const tex = writer.fit(handle.textureId)
                    if (!tex) { appendFailed = true; break }
                    // Premultiplied out-image; the split divides the alpha
                    // back out for the color stream.
                    const ok = matteExportId
                        ? magerie.video.appendFrameExportSplit(exportId, matteExportId, tex)
                        : magerie.video.appendFrameExport(exportId, tex)
                    if (tex !== handle.textureId) magerie.gpu?.releaseTexture(tex)
                    if (!ok) { appendFailed = true; break }
                    if (exportPassedEmbedCeiling(exportId, matteExportId)) { tooLarge = true; break }
                }
                magerie.progress.update(progressId, i + 1)
                if (i === 0 || Date.now() - lastYield >= YIELD_BUDGET_MS) {
                    await yieldFrame()
                    lastYield = Date.now()
                }
            }
            await restore()

            if (cancelled || appendFailed || tooLarge || encoderStopped) {
                magerie.video.cancelFrameExport(exportId)
                if (matteExportId) magerie.video.cancelFrameExport(matteExportId)
                if (cancelled) magerie.progress.clear(progressId)
                else if (encoderStopped) magerie.progress.fail(progressId, bakeFailMessage("Render failed", ENCODER_STOPPED))
                else magerie.progress.fail(progressId, tooLarge ? EMBED_TOO_LARGE : "Render failed - frame append")
                return
            }

            // matteRef "" on an opaque bake clears a previous alpha bake's.
            const persist = (assetRef: string, matteRef: string) => {
                // NODE-STABLE, so placed Timeline clips resolve the new asset.
                const guid = params.sourceGuid || bake(generateGuid)
                const set = (paramKey: string, value: unknown) =>
                    dispatchGraphActionRef.current?.({
                        type: "paramChange", nodeId, paramKey, value,
                        interim: false, transient: true, dirties: true,
                    })
                set("assetRef", assetRef)
                set("sourceGuid", guid)
                set("bakeFps", fps)
                set("bakeDurationSec", durationSec)
                // What the writer used, so the descriptor never re-derives it
                // from inputs that can move.
                set("bakeWidth", w)
                set("bakeHeight", h)
                set("bakeRevision", bakeRevision)
                set("bakeMatteRef", matteRef)
                set("lastBakeAt", boardNow())
                magerie.progress.done(progressId)
            }
            magerie.video.finishFrameExport(exportId, async (writtenPath: string) => {
                const finished = jobTurn(bake, frameCount)
                if (finished) await finished
                if (!writtenPath) {
                    if (matteExportId) magerie.video.cancelFrameExport(matteExportId)
                    magerie.progress.fail(progressId, "Render failed")
                    return
                }
                if (!matteExportId) {
                    const assetRef = await bake(() => embedGeneratedFileAsync(docHandleRef.current, writtenPath))
                    if (!assetRef) { magerie.progress.fail(progressId, "Could not embed the video"); return }
                    persist(assetRef, "")
                    return
                }
                magerie.video.finishFrameExport(matteExportId, async (matteWritten: string) => {
                    const assetRef = await bake(() => embedGeneratedFileAsync(docHandleRef.current, writtenPath))
                    if (!assetRef) { magerie.progress.fail(progressId, "Could not embed the video"); return }
                    const matteRef = matteWritten ? (await bake(() => embedGeneratedFileAsync(docHandleRef.current, matteWritten)) || "") : ""
                    if (!matteRef) { magerie.progress.fail(progressId, "Could not embed the alpha matte"); return }
                    persist(assetRef, matteRef)
                })
            })
        })()
    }, [pipelineEngine, playbackStore, graphRef, dispatchGraphActionRef, docHandleRef, isPlayingRef, pauseRef, playRef])

    return { handleFrameStatesBakeFromNode }
}
