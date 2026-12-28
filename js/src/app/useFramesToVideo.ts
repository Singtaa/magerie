// Frames to Video's Render: each upstream imageArray entry over the paper
// colour (frames are often transparent stroke layers), TIMES its hold. Inside
// a Subgraph it renders where it lives, its frames from the interior table
// (#874, bakeTarget.ts).

import { useCallback } from "react"
import { generateGuid } from "../graph-model"
import { hexToRgba } from "../utils"
import { materializeImageArrayFrame, releaseMaterializedFrame } from "../image-array"
import { bakeFit } from "./bakeFit"
import { embedGeneratedFileAsync } from "./embedFileToHandle"
import { resolveBakeTarget } from "./bakeTarget"
import { EMBED_TOO_LARGE, exportPassedEmbedCeiling, bakeFailMessage } from "./embedCeiling"
import { ENCODER_STOPPED, waitForFrameExportRoom } from "./frameExportRoom"
import type { FramesToVideoParams } from "../video"
import type { UseFramesToVideoOptions, UseFramesToVideoResult, FrameExportWait } from "./types"
import { boardNow } from "../determinism"

export function useFramesToVideo(options: UseFramesToVideoOptions): UseFramesToVideoResult {
    const { graphRef, dispatchGraphActionRef, docHandleRef, pipelineEngine, subgraphPathRef } = options

    const handleFramesToVideoFromNode = useCallback((nodeId: string, graphPath?: string[]) => {
        if (!magerie.video.capabilities().export) {
            magerie.dialog.showAlert({ title: "Render Not Available", message: "Video render is not available on this system.", buttons: ["OK"] }, () => {})
            return
        }
        const gpu = magerie.gpu
        if (!gpu) return
        const target = resolveBakeTarget(nodeId, graphRef, dispatchGraphActionRef, graphPath, subgraphPathRef)
        if (!target) return
        const { graph, path: inside, leftLevel, stopForLevel } = target
        const node = graph.nodes.find(n => n.id === nodeId)!
        const params = node.params as unknown as FramesToVideoParams

        const conn = graph.connections.find(c => c.toNodeId === nodeId && c.toPortId.includes("in-frames"))
        if (!conn) {
            magerie.dialog.showAlert({ title: "Nothing to Render", message: "Connect frames to render (a Flipbook or Frame Baker output).", buttons: ["OK"] }, () => {})
            return
        }
        const upstreamId = conn.fromNodeId
        const upstreamOut = inside
            ? pipelineEngine?.getInteriorOutput(inside, upstreamId, conn.fromPortId)
            : pipelineEngine?.getNodeOutput(upstreamId, conn.fromPortId)
        const desc = upstreamOut?.type === "imageArray" ? upstreamOut.descriptor : null
        if (!desc || desc.frames.length === 0) {
            magerie.dialog.showAlert({ title: "Nothing to Render", message: "The connected source has no frames yet.", buttons: ["OK"] }, () => {})
            return
        }
        const handle = docHandleRef.current
        if (!handle) {
            magerie.dialog.showAlert({ title: "Render Failed", message: "No document to embed the video into.", buttons: ["OK"] }, () => {})
            return
        }

        // Opaque paper: a picture under the 48 px floor scales up to it.
        const writer = bakeFit(desc.width || 1024, desc.height || 1024, false)
        const { w, h } = writer
        const fps = Math.max(1, Math.min(60, Math.round(params.fps || 12)))
        const paper = hexToRgba(params.backgroundColor || "#ffffff")
        const readAsset = (ref: string) => handle.readAsset(ref)

        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-frames-video")
        magerie.fs.mkdir(dir, true)
        const outPath = magerie.fs.join(dir, `${nodeId}-${Date.now()}.mp4`)
        const exportId = magerie.video.createFrameExport(outPath, w, h, fps)
        if (!exportId) {
            magerie.dialog.showAlert({ title: "Render Failed", message: "Could not start the video writer.", buttons: ["OK"] }, () => {})
            return
        }
        const paperTex = gpu.createBlankTexture(w, h, paper.r, paper.g, paper.b, 1)

        const yieldFrame = () => new Promise<void>(r => setTimeout(r, 0))
        const YIELD_BUDGET_MS = 48

        void (async () => {
            const frames = desc.frames
            const progressId = magerie.progress.start("Rendering frames to video", frames.length)
            let lastYield = Date.now()
            let appended = 0
            let failStep = ""
            for (let i = 0; i < frames.length; i++) {
                if (magerie.progress.isCancelled(progressId) || leftLevel()) {
                    magerie.video.cancelFrameExport(exportId)
                    if (leftLevel()) stopForLevel(progressId)
                    else magerie.progress.clear(progressId)
                    if (paperTex) gpu.releaseTexture(paperTex)
                    return
                }
                const mat = materializeImageArrayFrame(frames[i], { readAsset, gpu })
                if (!mat) {
                    // Skip, don't abort.
                    magerie.progress.update(progressId, i + 1)
                    continue
                }
                const fitted = writer.fit(mat.textureId)
                if (!fitted) {
                    releaseMaterializedFrame(mat, gpu)
                    failStep = "a frame did not scale"
                    break
                }
                const composed = paperTex ? gpu.blendTextures(paperTex, fitted, 0, 1.0) : ""
                if (composed && fitted !== mat.textureId) gpu.releaseTexture(fitted)
                const appendTex = composed || fitted
                const hold = frames[i].hold && frames[i].hold! > 1 ? frames[i].hold! : 1
                let ok = true
                let room: FrameExportWait = "room"
                for (let k = 0; k < hold && ok; k++) {
                    room = await waitForFrameExportRoom([exportId], () => magerie.progress.isCancelled(progressId))
                    if (room !== "room") break
                    ok = magerie.video.appendFrameExport(exportId, appendTex)
                }
                if (composed) gpu.releaseTexture(composed)
                else if (fitted !== mat.textureId) gpu.releaseTexture(fitted)
                releaseMaterializedFrame(mat, gpu)
                if (room === "cancelled") {
                    magerie.video.cancelFrameExport(exportId)
                    magerie.progress.clear(progressId)
                    if (paperTex) gpu.releaseTexture(paperTex)
                    return
                }
                if (room === "stopped") { failStep = ENCODER_STOPPED; break }
                if (!ok) { failStep = `frame append (${w}x${h})`; break }
                if (exportPassedEmbedCeiling(exportId)) { failStep = EMBED_TOO_LARGE; break }
                appended += hold
                magerie.progress.update(progressId, i + 1)
                if (i === 0 || Date.now() - lastYield >= YIELD_BUDGET_MS) {
                    await yieldFrame()
                    lastYield = Date.now()
                }
            }
            if (paperTex) gpu.releaseTexture(paperTex)
            if (failStep) { magerie.video.cancelFrameExport(exportId); magerie.progress.fail(progressId, bakeFailMessage("Render failed", failStep)); return }
            if (appended === 0) { magerie.video.cancelFrameExport(exportId); magerie.progress.fail(progressId, "Render failed - no frame could be read"); return }

            magerie.video.finishFrameExport(exportId, async (writtenPath: string) => {
                if (!writtenPath) { magerie.progress.fail(progressId, "Render failed"); return }
                // Before embedding, so a Render whose level was left embeds nothing.
                if (leftLevel()) { stopForLevel(progressId); try { magerie.fs.delete(writtenPath) } catch { /* temp sweep */ } return }
                const assetRef = await embedGeneratedFileAsync(docHandleRef.current, writtenPath)
                if (!assetRef) { magerie.progress.fail(progressId, "Could not embed the video"); return }
                // NODE-STABLE, so placed Timeline clips update in place.
                const guid = params.sourceGuid || generateGuid()
                const bake = {
                    assetRef,
                    sourceGuid: guid,
                    width: w,
                    height: h,
                    bakeFps: fps,
                    bakeFrameCount: appended,
                    bakeDurationSec: appended / fps,
                    bakeSourceRevision: desc.revision ?? 0,
                    bakeUpstreamId: upstreamId,
                    lastBakeAt: boardNow(),
                }
                if (target.persist(bake, { progressId, label: `Render ${node.label ?? "Frames to Video"}` })) magerie.progress.done(progressId)
                try { magerie.fs.delete(writtenPath) } catch { /* temp sweep */ }
            })
        })()
    }, [graphRef, dispatchGraphActionRef, docHandleRef, pipelineEngine, subgraphPathRef])

    return { handleFramesToVideoFromNode }
}
