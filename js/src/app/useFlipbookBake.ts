// The Flipbook's Render Video: each frame `hold` times at the node's fps,
// over the PAPER (backgroundColor at paperOpacity), what the user sees while
// drawing. Onion skins and the Background input never appear.
//
// Translucent paper keeps real alpha: a COLOR and a LUMA-MATTE stream, both
// opaque H.264 (docs/archive/reviews/alpha-spike-419.md); our compositors
// rebuild the alpha.
//
// `bakeRevision` is the store's content revision at bake time; the node shows
// stale when the live one diverges (seeded from it at load, so an untouched
// reload reads fresh).
//
// The frames are read as the board reads them (materializeImageArrayFrame):
// the live canvas, else the frame's saved asset. The canvas store exists only
// once the node's board has been shown, and a drop renders a Flipbook inside
// a Subgraph nobody entered since the open.

import { useCallback } from "react"
import { generateGuid } from "../graph-model"
import { getFlipbookSessions } from "../canvas"
import { materializeImageArrayFrame, releaseMaterializedFrame } from "../image-array"
import { embedGeneratedFileAsync } from "./embedFileToHandle"
import { resolveBakeTarget } from "./bakeTarget"
import { EMBED_TOO_LARGE, exportPassedEmbedCeiling, bakeFailMessage } from "./embedCeiling"
import { ENCODER_STOPPED, waitForFrameExportRoom } from "./frameExportRoom"
import { bakeFit } from "./bakeFit"
import { FLIPBOOK_MAX_HOLD } from "../nodes"
import type { FlipbookParams } from "../video"
import type { UseFlipbookBakeOptions, UseFlipbookBakeResult } from "./types"
import { boardNow, forkTake, jobTurn } from "../determinism"

/** White on malformed input, as the paper default. */
function parsePaperColor(hex: string | undefined): { r: number; g: number; b: number } {
    if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return { r: 1, g: 1, b: 1 }
    return {
        r: parseInt(hex.slice(1, 3), 16) / 255,
        g: parseInt(hex.slice(3, 5), 16) / 255,
        b: parseInt(hex.slice(5, 7), 16) / 255,
    }
}

export function useFlipbookBake(options: UseFlipbookBakeOptions): UseFlipbookBakeResult {
    const { graphRef, dispatchGraphActionRef, docHandleRef, subgraphPathRef } = options

    const handleFlipbookBakeFromNode = useCallback((nodeId: string, graphPath?: string[]) => {
        if (!magerie.video.capabilities().export) {
            magerie.dialog.showAlert({
                title: "Render Not Available",
                message: "Video render is not available on this system.",
                buttons: ["OK"],
            }, () => {})
            return
        }
        // Inside a Subgraph too (#874): the frames are the node's own, by id.
        const target = resolveBakeTarget(nodeId, graphRef, dispatchGraphActionRef, graphPath, subgraphPathRef)
        if (!target) return
        const { leftLevel, stopForLevel } = target
        const node = target.graph.nodes.find(n => n.id === nodeId)!
        const params = node.params as unknown as FlipbookParams
        const frames = (params.frames ?? []).map(f => ({
            id: f.id,
            hold: Math.max(1, Math.min(FLIPBOOK_MAX_HOLD, f.hold || 1)),
        }))
        if (frames.length === 0) {
            magerie.dialog.showAlert({ title: "Nothing to Render", message: "The Flipbook has no frames yet.", buttons: ["OK"] }, () => {})
            return
        }

        const fps = Math.max(1, Math.min(60, params.fps ?? 12))
        const frameCount = frames.reduce((sum, f) => sum + f.hold, 0)
        const durationSec = frameCount / fps
        // The store's, or the one it would start at (useFlipbookFrames).
        const liveRevision = () => getFlipbookSessions(nodeId)?.contentRevision ?? params.bakeRevision ?? 0
        const revisionAtBake = liveRevision()
        // The frame canvas size, which a store fixes at creation from these.
        const store = getFlipbookSessions(nodeId)
        const canvasW = store?.width ?? Math.max(1, params.width || 1024)
        const canvasH = store?.height ?? Math.max(1, params.height || 1024)
        const paper = parsePaperColor(params.backgroundColor)
        // createBlankTexture takes STRAIGHT colour and premultiplies; the
        // composite stays premultiplied and appendFrameExportSplit divides
        // the alpha back out.
        const paperAlpha = Math.max(0, Math.min(1, params.paperOpacity ?? 1))
        const alpha = paperAlpha < 1
        // H.264: even, floored at 48; under it, padded with alpha, else
        // scaled. The executor recomputes this (`bakeRaster`), so nothing is
        // persisted.
        const writer = bakeFit(params.width || 1024, params.height || 1024, alpha)
        const { w, h } = writer

        const gpu = magerie.gpu
        if (!gpu) return
        const paperTex = gpu.createBlankTexture(canvasW, canvasH, paper.r, paper.g, paper.b, paperAlpha)
        const readAsset = (ref: string) => docHandleRef.current?.readAsset(ref) ?? null
        if (!paperTex) {
            magerie.dialog.showAlert({ title: "Render Failed", message: "Could not prepare the frame compositor.", buttons: ["OK"] }, () => {})
            return
        }

        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-flipbook")
        magerie.fs.mkdir(dir, true)
        const stamp = Date.now()
        const outPath = magerie.fs.join(dir, `${nodeId}-${stamp}.mp4`)
        const mattePath = alpha ? magerie.fs.join(dir, `${nodeId}-${stamp}-matte.mp4`) : ""
        const exportId = magerie.video.createFrameExport(outPath, w, h, fps)
        const matteExportId = alpha ? magerie.video.createFrameExport(mattePath, w, h, fps) : ""
        if (!exportId || (alpha && !matteExportId)) {
            if (exportId) magerie.video.cancelFrameExport(exportId)
            if (matteExportId) magerie.video.cancelFrameExport(matteExportId)
            gpu.releaseTexture(paperTex)
            magerie.dialog.showAlert({ title: "Render Failed", message: "Could not start the video writer.", buttons: ["OK"] }, () => {})
            return
        }

        // The next tick, so the UI paints and Cancel stays live.
        const yieldFrame = () => new Promise<void>(r => setTimeout(r, 0))
        const YIELD_BUDGET_MS = 48
        let lastYield = Date.now()
        // A turn per frame read and one at the finish: a replay meets an
        // edit at the frame its take did (Record Mode).
        const bake = forkTake("bake")

        void (async () => {
            const progressId = magerie.progress.start("Rendering animation", frameCount)
            console.log(`[flipbook-bake] ${nodeId}: frames=${frames.length} appended=${frameCount} fps=${fps} ${w}x${h} rev=${revisionAtBake} alpha=${alpha}`)
            let cancelled = false
            let leftMidway = false
            let failStep = ""
            let appended = 0
            // The writer reads appended textures ASYNCHRONOUSLY: all stay
            // alive until finish/cancel.
            const composedTextures: string[] = []
            const releaseComposed = () => {
                for (const tex of composedTextures) {
                    if (gpu.hasTexture(tex)) gpu.releaseTexture(tex)
                }
                composedTextures.length = 0
            }
            for (const [fi, frame] of frames.entries()) {
                if (cancelled || failStep) break
                const turn = jobTurn(bake, fi)
                if (turn) await turn
                if (leftLevel()) { leftMidway = true; break }
                // Edits mid-bake (it yields) shift the frames: abort.
                if (liveRevision() !== revisionAtBake) {
                    failStep = "frames changed during the render"
                    break
                }
                const source = materializeImageArrayFrame({ canvas: { nodeId, frameId: frame.id } }, { readAsset, gpu })
                if (!source) { failStep = "a frame's canvas is unavailable"; break }
                const blended = gpu.blendTextures(paperTex, source.textureId, 0, 1.0)
                releaseMaterializedFrame(source, gpu)
                if (!blended) { failStep = "frame compositing"; break }
                composedTextures.push(blended)
                const composed = writer.fit(blended)
                if (!composed) { failStep = "a frame did not scale"; break }
                if (composed !== blended) composedTextures.push(composed)
                for (let k = 0; k < frame.hold; k++) {
                    if (magerie.progress.isCancelled(progressId)) { cancelled = true; break }
                    const room = await waitForFrameExportRoom([exportId, matteExportId], () => magerie.progress.isCancelled(progressId))
                    if (room === "cancelled") { cancelled = true; break }
                    if (room === "stopped") { failStep = ENCODER_STOPPED; break }
                    const ok = alpha && matteExportId
                        ? magerie.video.appendFrameExportSplit(exportId, matteExportId, composed)
                        : magerie.video.appendFrameExport(exportId, composed)
                    if (!ok) {
                        failStep = `frame append (${w}x${h})`
                        break
                    }
                    if (exportPassedEmbedCeiling(exportId, matteExportId)) { failStep = EMBED_TOO_LARGE; break }
                    appended++
                    magerie.progress.update(progressId, appended)
                    if (appended === 1 || Date.now() - lastYield >= YIELD_BUDGET_MS) {
                        await yieldFrame()
                        lastYield = Date.now()
                    }
                }
            }
            gpu.releaseTexture(paperTex)

            if (cancelled || leftMidway || failStep) {
                magerie.video.cancelFrameExport(exportId)
                if (matteExportId) magerie.video.cancelFrameExport(matteExportId)
                releaseComposed()
                if (leftMidway) stopForLevel(progressId)
                else if (cancelled) magerie.progress.clear(progressId)
                else magerie.progress.fail(progressId, bakeFailMessage("Render failed", failStep))
                return
            }

            // matteRef "" on an opaque bake clears a previous alpha bake's, so
            // no stale matte lands over fresh colour.
            const persist = (assetRef: string, matteRef: string) => {
                // NODE-STABLE, so placed Timeline clips resolve to the new asset.
                const guid = params.sourceGuid || bake(generateGuid)
                // QUIET: derived output, not intent. Undoable writes from an
                // async encoder callback landed mid Cmd+Z run and wiped redo.
                // Still content (`dirties`), or a later edit + Cmd+Z
                // un-dirties the doc and the bake is lost on close.
                const baked = {
                    assetRef,
                    sourceGuid: guid,
                    bakeFps: fps,
                    bakeFrameCount: frameCount,
                    bakeDurationSec: durationSec,
                    bakeRevision: revisionAtBake,
                    bakeMatteRef: matteRef,
                    lastBakeAt: boardNow(),
                }
                if (target.persist(baked, { progressId, label: `Render ${node.label ?? "Flipbook"}`, quiet: true })) magerie.progress.done(progressId)
            }
            magerie.video.finishFrameExport(exportId, async (writtenPath: string) => {
                const finished = jobTurn(bake, frames.length)
                if (finished) await finished
                if (!writtenPath) {
                    releaseComposed()
                    if (matteExportId) magerie.video.cancelFrameExport(matteExportId)
                    magerie.progress.fail(progressId, "Render failed")
                    return
                }
                // Before embedding, so a Render whose level was left embeds nothing.
                if (leftLevel()) {
                    releaseComposed()
                    if (matteExportId) magerie.video.cancelFrameExport(matteExportId)
                    stopForLevel(progressId)
                    return
                }
                if (!alpha || !matteExportId) {
                    releaseComposed()
                    const assetRef = await bake(() => embedGeneratedFileAsync(docHandleRef.current, writtenPath))
                    if (!assetRef) { magerie.progress.fail(progressId, "Could not embed the video"); return }
                    persist(assetRef, "")
                    return
                }
                // The matte writer still reads the composed textures.
                magerie.video.finishFrameExport(matteExportId, async (matteWritten: string) => {
                    releaseComposed()
                    const assetRef = await bake(() => embedGeneratedFileAsync(docHandleRef.current, writtenPath))
                    if (!assetRef) { magerie.progress.fail(progressId, "Could not embed the video"); return }
                    const matteRef = matteWritten ? (await bake(() => embedGeneratedFileAsync(docHandleRef.current, matteWritten)) || "") : ""
                    if (!matteRef) { magerie.progress.fail(progressId, "Could not embed the alpha matte"); return }
                    persist(assetRef, matteRef)
                })
            })
        })().catch((e) => {
            console.log(`[flipbook-bake] error: ${e instanceof Error ? e.message : String(e)}`)
        })
    }, [graphRef, dispatchGraphActionRef, docHandleRef, subgraphPathRef])

    return { handleFlipbookBakeFromNode }
}
