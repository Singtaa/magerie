// Render on a filter fed a video (#1060 P2c, docs/filters-on-video-design.md):
// its live video, frame by frame, as playback makes it. The source frame the
// video shows, its region steps run on it at the video's own clock, the
// source's matte after them, then encoded and embedded. The node then plays
// the render (pipeline lowerFedFilterRequest) with the source's sound live.
//
// A matte stream starts only at the first frame that is not opaque (the GPU
// alpha histogram), with white for the frames before it, so an opaque render
// plays as one stream and a Color Key still cuts.

import { useCallback, useRef } from "react"
import { generateGuid, toLocalPortId } from "../graph-model"
import { getNodeRegistry, signingPortId } from "../nodes"
import { computeFedRenderHash, fedFeedHash, fedFrameSource, runRegionStep, videoRegionSteps, RENDERED_VIDEO_PARAM } from "../video"
import { pendingVideoMessage } from "./pendingVideo"
import type { FedVideoRender } from "../video"
import { embedGeneratedFileAsync } from "./embedFileToHandle"
import { resolveBakeTarget } from "./bakeTarget"
import { EMBED_TOO_LARGE, exportPassedEmbedCeiling, bakeFailMessage } from "./embedCeiling"
import { ENCODER_STOPPED, waitForFrameExportRoom } from "./frameExportRoom"
import { renderMatte } from "./renderMatte"
import { bakeFit } from "./bakeFit"
import type { BakeFit } from "./bakeFit"
import type { UseFedFilterRenderOptions, UseFedFilterRenderResult } from "./types"

type Decoded = { textureId: string; width: number; height: number } | null

interface FrameSource {
    read(sourceTime: number): Promise<Decoded>
    /** Why reads now answer null for good, "" when they do not (#1091, #1494). */
    failure(): string
    close(): void
}

/** In order, each frame decoded once; a source the reader can't open (none
 *  on the Mac today) seeks per frame instead. */
function openFrameSource(path: string): FrameSource {
    const readerId = magerie.video.createFrameReader(path, 0)
    if (!readerId) {
        return { read: (t) => new Promise(r => magerie.video.thumbnail(path, t, 0, r)), failure: () => "", close: () => {} }
    }
    return {
        read: (t) => new Promise(r => magerie.video.readFrameUpTo(readerId, t, r)),
        failure: () => magerie.video.frameReaderFailure(readerId),
        close: () => magerie.video.closeFrameReader(readerId),
    }
}

const release = (id: string) => magerie.gpu?.releaseTexture(id)

export function useFedFilterRender(options: UseFedFilterRenderOptions): UseFedFilterRenderResult {
    const { pipelineEngine, graphRef, dispatchGraphActionRef, docHandleRef, subgraphPathRef } = options
    const runningRef = useRef(new Set<string>())

    const handleFedFilterRenderFromNode = useCallback((nodeId: string, graphPath?: string[]) => {
        if (runningRef.current.has(nodeId)) return
        if (!magerie.video.capabilities().export) {
            magerie.dialog.showAlert({ title: "Render Not Available", message: "Video render is not available on this system.", buttons: ["OK"] }, () => {})
            return
        }
        const target = resolveBakeTarget(nodeId, graphRef, dispatchGraphActionRef, graphPath, subgraphPathRef)
        if (!target) return
        const { graph, leftLevel, stopForLevel } = target
        const node = graph.nodes.find(n => n.id === nodeId)!
        const imageOut = node.outputs.find(p => p.type === "image")
        const portId = imageOut ? toLocalPortId(nodeId, imageOut.id) : ""
        const live = portId ? pipelineEngine.fedFilterLiveVideo(nodeId, portId) : undefined
        const steps = live ? videoRegionSteps(live) : []
        const first = live ? fedFrameSource(live, 0) : undefined
        const pending = pendingVideoMessage(live)
        if (pending) {
            magerie.dialog.showAlert({ title: "Nothing to Render Yet", message: pending, buttons: ["OK"] }, () => {})
            return
        }
        if (!live || steps.length === 0 || !first) {
            magerie.dialog.showAlert({ title: "Nothing to Render", message: "Wire a video into this filter.", buttons: ["OK"] }, () => {})
            return
        }
        const previous = (node.params as Record<string, unknown> | undefined)?.[RENDERED_VIDEO_PARAM] as FedVideoRender | undefined
        const graphHash = computeFedRenderHash(nodeId, graph.nodes, graph.connections, signingPortId)
        // On the graph its last step runs in, as its lowering will read it.
        const feedHash = fedFeedHash(steps[steps.length - 1].g, nodeId, signingPortId)
        const label = node.label || getNodeRegistry().get(node.type)?.displayName || "filter"
        const fps = Math.max(1, Math.round(live.fps || 30))
        const frameCount = Math.max(1, Math.round(live.duration * fps))
        // Full resolution, as export: never the editing proxy.
        const color = openFrameSource(first.clip.sourceRef.path)
        const sourceMatte = first.clip.sourceRef.mattePath ? openFrameSource(first.clip.sourceRef.mattePath) : null
        const engine = pipelineEngine

        const runSteps = (frame: string, w: number, h: number, clipTime: number, matte: Decoded, owned: string[]): string | undefined => {
            let current = frame
            for (const step of steps) {
                const out = runRegionStep((...run) => engine.runRegion(...run), step, current, w, h, clipTime)
                if (!out) return undefined
                owned.push(out)
                current = out
            }
            if (!matte) return current
            const matted = magerie.gpu?.applyMask(current, matte.textureId, 0)
            if (!matted) return undefined
            owned.push(matted)
            return matted
        }

        runningRef.current.add(nodeId)
        void (async () => {
            const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-video-render")
            magerie.fs.mkdir(dir, true)
            const stamp = Date.now()
            const outPath = magerie.fs.join(dir, `${nodeId}-${stamp}.mp4`)
            const mattePath = magerie.fs.join(dir, `${nodeId}-${stamp}-matte.mp4`)
            let exportId = ""
            const alphaMatte = renderMatte(mattePath, fps)
            let w = 0, h = 0
            let writer: BakeFit | null = null
            const progressId = magerie.progress.start(`Rendering ${label}`, frameCount)
            let failStep = ""
            let stopped: "cancelled" | "left" | "" = ""
            const cancelExports = () => {
                if (exportId) magerie.video.cancelFrameExport(exportId)
                if (alphaMatte.exportId) magerie.video.cancelFrameExport(alphaMatte.exportId)
            }
            for (let i = 0; i < frameCount; i++) {
                if (magerie.progress.isCancelled(progressId)) { stopped = "cancelled"; break }
                if (leftLevel()) { stopped = "left"; break }
                if (i > 0) {
                    const room = await waitForFrameExportRoom([exportId, alphaMatte.exportId], () => magerie.progress.isCancelled(progressId))
                    if (room === "cancelled") { stopped = "cancelled"; break }
                    if (room === "stopped") { failStep = ENCODER_STOPPED; break }
                }
                const at = fedFrameSource(live, i / fps)!
                const [frame, matte] = await Promise.all([color.read(at.sourceTime), sourceMatte ? sourceMatte.read(at.sourceTime) : null])
                const owned: string[] = []
                if (frame) owned.push(frame.textureId)
                if (matte) owned.push(matte.textureId)
                try {
                    if (!frame || (sourceMatte && !matte)) {
                        failStep = color.failure() || sourceMatte?.failure() || "the source video ended early"
                        break
                    }
                    const out = runSteps(frame.textureId, frame.width, frame.height, at.clipTime, matte, owned)
                    if (!out) { failStep = "a filter did not run on a frame"; break }
                    if (!writer) {
                        const size = magerie.gpu?.getTextureSize(out) ?? { width: frame.width, height: frame.height }
                        // The render stands in for the live picture, so it
                        // keeps the picture's shape: scaled, alpha or not.
                        writer = bakeFit(size.width, size.height, false)
                        w = writer.w
                        h = writer.h
                        exportId = magerie.video.createFrameExport(outPath, w, h, fps)
                        if (!exportId) { failStep = "the video writer could not start"; break }
                    }
                    const written = writer.fit(out)
                    if (!written) { failStep = "a frame did not scale"; break }
                    if (written !== out) owned.push(written)
                    failStep = alphaMatte.append(exportId, w, h, i, written, `frame append (${w}x${h})`)
                    if (failStep) break
                    if (exportPassedEmbedCeiling(exportId, alphaMatte.exportId)) { failStep = EMBED_TOO_LARGE; break }
                } finally {
                    for (const id of owned) release(id)
                }
                magerie.progress.update(progressId, i + 1)
            }
            color.close()
            sourceMatte?.close()

            if (stopped || failStep) {
                runningRef.current.delete(nodeId)
                cancelExports()
                if (stopped === "left") stopForLevel(progressId)
                else if (stopped === "cancelled") magerie.progress.clear(progressId)
                else magerie.progress.fail(progressId, bakeFailMessage("Render failed", failStep))
                return
            }

            const persist = (assetRef: string, matteRef: string) => {
                runningRef.current.delete(nodeId)
                const render: FedVideoRender = {
                    portId,
                    assetRef,
                    matteRef,
                    // Node-stable, so a Render again keeps placed Timeline clips.
                    sourceGuid: previous?.sourceGuid || generateGuid(),
                    width: w,
                    height: h,
                    fps,
                    duration: frameCount / fps,
                    graphHash,
                    feedHash,
                }
                if (!target.persist({ [RENDERED_VIDEO_PARAM]: render }, { progressId, label: `Render ${label}` })) return
                magerie.progress.done(progressId)
            }
            const fail = (message: string) => {
                runningRef.current.delete(nodeId)
                magerie.progress.fail(progressId, message)
            }
            magerie.video.finishFrameExport(exportId, async (writtenPath: string) => {
                if (!writtenPath) {
                    if (alphaMatte.exportId) magerie.video.cancelFrameExport(alphaMatte.exportId)
                    fail("Render failed")
                    return
                }
                if (leftLevel()) {
                    if (alphaMatte.exportId) magerie.video.cancelFrameExport(alphaMatte.exportId)
                    runningRef.current.delete(nodeId)
                    stopForLevel(progressId)
                    return
                }
                const assetRef = await embedGeneratedFileAsync(docHandleRef.current, writtenPath)
                if (!assetRef) {
                    if (alphaMatte.exportId) magerie.video.cancelFrameExport(alphaMatte.exportId)
                    fail("Could not embed the video")
                    return
                }
                if (!alphaMatte.exportId) { persist(assetRef, ""); return }
                magerie.video.finishFrameExport(alphaMatte.exportId, async (matteWritten: string) => {
                    const matteRef = matteWritten ? await embedGeneratedFileAsync(docHandleRef.current, matteWritten) : null
                    // A cut frame without its matte would play opaque.
                    if (!matteRef) { fail("Could not embed the matte"); return }
                    persist(assetRef, matteRef)
                })
            })
        })()
    }, [pipelineEngine, graphRef, dispatchGraphActionRef, docHandleRef, subgraphPathRef])

    return { handleFedFilterRenderFromNode }
}
