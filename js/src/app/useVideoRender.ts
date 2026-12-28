// The Video Render node's Render: drive playback time frame by frame, as the
// transport does, execute the node's IMAGE feed, encode, embed, so the node
// becomes a video SOURCE. Time nodes output their static value when NOT
// playing, so the bake plays around the loop and restores time and state.
//
// A node inside a Subgraph renders where it lives (#874, bakeTarget.ts): its
// frames come from the interior table, by its Subgraph path. A Render whose
// level the person leaves stops out loud, flat or inside: its frames and its
// bake are that level's.

import { useCallback } from "react"
import { generateGuid } from "../graph-model"
import { resetJavaScriptArmingForStop, signingPortId } from "../nodes"
import { computeUpstreamGraphHash } from "../video"
import { embedGeneratedFileAsync } from "./embedFileToHandle"
import { resolveBakeTarget } from "./bakeTarget"
import { EMBED_TOO_LARGE, exportPassedEmbedCeiling, bakeFailMessage } from "./embedCeiling"
import { ENCODER_STOPPED, waitForFrameExportRoom } from "./frameExportRoom"
import { renderMatte, isOpaque } from "./renderMatte"
import { bakeFit } from "./bakeFit"
import type { VideoRenderParams } from "../video"
import type { ImageHandle } from "../pipeline"
import type { UseVideoRenderOptions, UseVideoRenderResult } from "./types"
import { boardNow } from "../determinism"

// Replaced at build time by an esbuild define.
declare const process: { env: { MAGERIE_BAKE_PROFILE?: string } }

export function useVideoRender(options: UseVideoRenderOptions): UseVideoRenderResult {
    const { pipelineEngine, playbackStore, graphRef, dispatchGraphActionRef, docHandleRef, isPlayingRef, pauseRef, playRef, subgraphPathRef } = options

    const handleVideoRenderFromNode = useCallback((nodeId: string, graphPath?: string[]) => {
        if (!magerie.video.capabilities().export) {
            magerie.dialog.showAlert({
                title: "Render Not Available",
                message: "Video render is not available on this system.",
                buttons: ["OK"],
            }, () => {})
            return
        }
        const target = resolveBakeTarget(nodeId, graphRef, dispatchGraphActionRef, graphPath, subgraphPathRef)
        if (!target) return
        const { graph, path: inside, leftLevel, stopForLevel } = target
        const node = graph.nodes.find(n => n.id === nodeId)!
        const params = node.params as unknown as VideoRenderParams
        const durationSec = Math.max(0.1, params?.durationSec ?? 3)
        const fps = Math.max(1, Math.round(params?.fps ?? 30))

        const conn = graph.connections.find(c => c.toNodeId === nodeId && c.toPortId.includes("in-image"))
        if (!conn) {
            magerie.dialog.showAlert({ title: "Nothing to Render", message: "Connect an image to render.", buttons: ["OK"] }, () => {})
            return
        }
        const upstreamId = conn.fromNodeId
        // The connection's own port id: every node's output answers to it
        // (native strips the prefix for a definition port). A Subgraph has no
        // definition ports; its outputs exist only prefixed (#1049).
        const upstreamPort = conn.fromPortId
        const engine = pipelineEngine

        // MAGERIE_BAKE_PROFILE=1 ./run.sh: per-frame breakdown in the real app.
        const PROFILE = process.env.MAGERIE_BAKE_PROFILE === "1"
        let profStepMs = 0, profExecMs = 0

        const stepAndRead = async (t: number): Promise<ImageHandle | null> => {
            const s0 = PROFILE ? Date.now() : 0
            engine.setTime(t)
            // Inside a Subgraph that only feeds layer filters, its pass is
            // what fills the interior table this reads (#1057).
            engine.invalidateTimeNodes(inside)
            const s1 = PROFILE ? Date.now() : 0
            await engine.execute()
            const s2 = PROFILE ? Date.now() : 0
            const out = inside
                ? engine.getInteriorOutput(inside, upstreamId, upstreamPort)
                : engine.getNodeOutput(upstreamId, upstreamPort)
            if (PROFILE) { profStepMs = s1 - s0; profExecMs = s2 - s1 }
            return out && out.type === "image" ? out.handle : null
        }

        // A REAL tick, not a microtask: execute() resolves synchronously, so
        // without it the loop freezes the app. setTimeout(0), not RAF: the test
        // harness pumps timers. Batched: an idle app ticks on demand, hundreds
        // of ms apart, so per-frame yields spent a minute waiting.
        const yieldFrame = () => new Promise<void>(r => setTimeout(r, 0))
        const YIELD_BUDGET_MS = 48   // ~3 display frames
        let lastYield = Date.now()

        const frozenTime = playbackStore.getSnapshot().currentTime
        // The bake drives the engine itself; a running play() tick would
        // double-drive it and free a texture a downstream preview still binds.
        const wasPlaying = !!isPlayingRef?.current
        if (wasPlaying) pauseRef?.current?.()
        const restore = async () => {
            engine.setIsPlaying(false)
            engine.setFixedStepDt(null)
            await stepAndRead(frozenTime)
            // The next play re-arms JS nodes fresh, not from the bake-end state.
            resetJavaScriptArmingForStop()
            if (wasPlaying) playRef?.current?.()
        }

        void (async () => {
            // A FRESH run from t=0, or two Renders differ. The dt is pinned to
            // the frame step: the wall-clock MAX_FRAME_DT clamp would slow
            // stateful animation below 10 fps.
            resetJavaScriptArmingForStop()
            engine.setFixedStepDt(1 / fps)
            engine.setIsPlaying(true)
            const first = await stepAndRead(0)
            if (!first) {
                await restore()
                magerie.dialog.showAlert({ title: "Nothing to Render", message: "The upstream graph produced no image.", buttons: ["OK"] }, () => {})
                return
            }
            // H.264 needs EVEN dims, floored at 48 on both platforms
            // (`bakeFit`). A picture with alpha (often an odd, content-sized
            // Text) is cropped/padded natively, its margin transparent; an
            // opaque one under the floor scales up instead of growing black bars.
            const writer = bakeFit(first.width, first.height, first.isGPU && !isOpaque(first.textureId))
            const { w, h } = writer
            // Transparency anywhere adds a LUMA-MATTE stream beside the COLOR one,
            // both opaque H.264: no codec carries alpha portably, so our
            // compositors rebuild it (#1066: detected, as a fed filter's is).
            const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-video-render")
            magerie.fs.mkdir(dir, true)
            const stamp = Date.now()
            const outPath = magerie.fs.join(dir, `${nodeId}-${stamp}.mp4`)
            const matte = renderMatte(magerie.fs.join(dir, `${nodeId}-${stamp}-matte.mp4`), fps)
            const exportId = magerie.video.createFrameExport(outPath, w, h, fps)
            if (!exportId) {
                await restore()
                magerie.dialog.showAlert({ title: "Render Failed", message: "Could not start the video writer.", buttons: ["OK"] }, () => {})
                return
            }

            const frameCount = Math.max(1, Math.round(durationSec * fps))
            const progressId = magerie.progress.start("Rendering video", frameCount)
            let cancelled = false
            let leftMidway = false
            let appendFailStep = ""   // for the toast
            for (let i = 0; i < frameCount; i++) {
                if (magerie.progress.isCancelled(progressId)) { cancelled = true; break }
                if (leftLevel()) { leftMidway = true; break }
                // Room before a frame is read, as its handle is used at once
                // (the first was read already, for an empty queue).
                if (i > 0) {
                    const room = await waitForFrameExportRoom([exportId, matte.exportId], () => magerie.progress.isCancelled(progressId))
                    if (room === "cancelled") { cancelled = true; break }
                    if (room === "stopped") { appendFailStep = ENCODER_STOPPED; break }
                }
                const frameStart = PROFILE ? Date.now() : 0
                const handle = i === 0 ? first : await stepAndRead(i / fps)
                const afterStep = PROFILE ? Date.now() : 0
                if (handle && handle.isGPU) {
                    const tex = writer.fit(handle.textureId)
                    if (!tex) { appendFailStep = "a frame did not scale"; break }
                    // With a matte, one native readback splits the frame into both
                    // streams. A failure is a real encoder error, named in the toast.
                    appendFailStep = matte.append(exportId, w, h, i, tex,
                        `frame append (source ${handle.width}x${handle.height} -> writer ${w}x${h})`)
                    if (tex !== handle.textureId) magerie.gpu?.releaseTexture(tex)
                    if (appendFailStep) break
                    if (exportPassedEmbedCeiling(exportId, matte.exportId)) { appendFailStep = EMBED_TOO_LARGE; break }
                }
                magerie.progress.update(progressId, i + 1)
                if (PROFILE) {
                    const readAppendMs = Date.now() - afterStep
                    const totalMs = Date.now() - frameStart
                    const other = totalMs - profStepMs - profExecMs - readAppendMs
                    console.log(`[bake-profile] frame ${i + 1}/${frameCount} total=${totalMs}ms step=${profStepMs} exec=${profExecMs} readAppend=${readAppendMs} other=${other} (${w}x${h})`)
                }
                // Early, so even a short bake paints and stays cancellable.
                if (i === 0 || Date.now() - lastYield >= YIELD_BUDGET_MS) {
                    await yieldFrame()
                    lastYield = Date.now()
                }
            }
            await restore()

            if (cancelled || leftMidway) {
                magerie.video.cancelFrameExport(exportId)
                if (matte.exportId) magerie.video.cancelFrameExport(matte.exportId)
                if (leftMidway) stopForLevel(progressId)
                else magerie.progress.clear(progressId)
                return
            }
            if (appendFailStep) {
                magerie.video.cancelFrameExport(exportId)
                if (matte.exportId) magerie.video.cancelFrameExport(matte.exportId)
                magerie.progress.fail(progressId, bakeFailMessage("Render failed", appendFailStep))
                return
            }

            // One undoable batch, once both streams are embedded.
            const persist = (assetRef: string, matteRef: string) => {
                // NODE-STABLE, so a re-Render updates placed Timeline clips in place
                // instead of orphaning them.
                const guid = params.sourceGuid || generateGuid()
                const bake = {
                    assetRef,
                    sourceGuid: guid,
                    width: w,
                    height: h,
                    bakeDurationSec: durationSec,
                    bakeFps: fps,
                    bakeUpstreamId: upstreamId,   // stale cue
                    bakeGraphHash: computeUpstreamGraphHash(nodeId, graph.nodes, graph.connections, signingPortId),
                    bakeMatteRef: matteRef,       // "" = opaque
                    lastBakeAt: boardNow(),
                }
                if (!target.persist(bake, { progressId, label: `Render ${node.label ?? "Image to Video"}` })) return
                magerie.progress.done(progressId)
            }
            magerie.video.finishFrameExport(exportId, async (writtenPath: string) => {
                if (!writtenPath) { magerie.progress.fail(progressId, "Render failed"); return }
                // Before embedding, so a Render whose level was left embeds nothing.
                if (leftLevel()) { stopForLevel(progressId); return }
                const assetRef = await embedGeneratedFileAsync(docHandleRef.current, writtenPath)
                if (!assetRef) { magerie.progress.fail(progressId, "Could not embed the video"); return }
                if (!matte.exportId) { persist(assetRef, ""); return }
                magerie.video.finishFrameExport(matte.exportId, async (matteWritten: string) => {
                    const matteRef = matteWritten ? (await embedGeneratedFileAsync(docHandleRef.current, matteWritten) || "") : ""
                    persist(assetRef, matteRef)
                })
            })
        })()
    }, [pipelineEngine, playbackStore, graphRef, dispatchGraphActionRef, docHandleRef, isPlayingRef, pauseRef, playRef, subgraphPathRef])

    return { handleVideoRenderFromNode }
}
