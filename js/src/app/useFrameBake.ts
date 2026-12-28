// The Frame Baker's Bake: materialize each upstream imageArray entry (live
// canvas first, saved asset fallback), run the filter chain on the GPU, embed
// each result as a PNG asset. The node then serves a descriptor over them;
// holds carry through.
//
// Time-driven filter interiors are NOT advanced across frames: they sample
// the engine's frozen time. Results stage like any render (#1068): a
// cancelled bake's never enter the file.

import { useCallback } from "react"
import { assetRefFor } from "../assets"
import { getChildGraphId } from "../node-graph"
import { computeFilterBakeHash } from "../video"
import { materializeImageArrayFrame, releaseMaterializedFrame } from "../image-array"
import { generateAssetId } from "../document"
import { nodeRegistry, signingPortId } from "../nodes"
import type { ImageOpContext } from "../nodes"
import type { FrameBakerParams } from "../node-types"
import type { UseFrameBakeOptions, UseFrameBakeResult } from "./types"
import { boardNow } from "../determinism"

export function useFrameBake(options: UseFrameBakeOptions): UseFrameBakeResult {
    const { graphRef, dispatchGraphActionRef, docHandleRef, pipelineEngine, playbackStore, onBakeComplete } = options
    const resolveFilterGraphId = options.resolveFilterGraphId ?? getChildGraphId

    const handleFrameBakeFromNode = useCallback((nodeId: string) => {
        const gpu = magerie.gpu
        if (!gpu?.encodeTextureToPng) {
            magerie.dialog.showAlert({ title: "Bake Not Available", message: "Frame bake is not available on this system.", buttons: ["OK"] }, () => {})
            return
        }
        const graph = graphRef.current
        const node = graph.nodes.find(n => n.id === nodeId)
        if (!node) return
        const params = node.params as unknown as FrameBakerParams

        const conn = graph.connections.find(c => c.toNodeId === nodeId && c.toPortId.includes("in-frames"))
        if (!conn) {
            magerie.dialog.showAlert({ title: "Nothing to Bake", message: "Connect frames to bake (a Flipbook's Frames output).", buttons: ["OK"] }, () => {})
            return
        }
        const upstreamId = conn.fromNodeId
        const upstreamOut = pipelineEngine?.getNodeOutput(upstreamId, conn.fromPortId)
        const desc = upstreamOut?.type === "imageArray" ? upstreamOut.descriptor : null
        if (!desc || desc.frames.length === 0) {
            magerie.dialog.showAlert({ title: "Nothing to Bake", message: "The connected source has no frames yet.", buttons: ["OK"] }, () => {})
            return
        }
        const handle = docHandleRef.current
        if (!handle) {
            magerie.dialog.showAlert({ title: "Bake Failed", message: "No document to embed the frames into.", buttons: ["OK"] }, () => {})
            return
        }

        const w = Math.max(1, desc.width)
        const h = Math.max(1, desc.height)
        const readAsset = (ref: string) => handle.readAsset(ref)
        const materializeCtx = { readAsset, gpu }

        // Subgraph filters run through runFilterGraph; `imageOp` nodes (the
        // addon models) run here, since a runFilterGraph interior cannot park
        // on real async I/O. The input is owned only when the materializer
        // decoded it: a live-canvas texture is borrowed.
        // Each imageOp sees ITS OWN prior output as ctx.previousResult, held
        // outside the frame's owned list, released when replaced and on exit.
        const prevByEntry = new Map<string, { textureId: string; width: number; height: number }>()
        const releasePrevResults = (): void => {
            for (const prev of prevByEntry.values()) gpu.releaseTexture(prev.textureId)
            prevByEntry.clear()
        }
        const opCtx = (fid: string, isCancelled: () => boolean): ImageOpContext => ({
            gpu,
            isCancelled,
            previousResult: prevByEntry.get(fid),
            // Connections carry prefixed port ids, defs short ones.
            getInput: (portId: string) => {
                const conn = graph.connections.find(c => c.toNodeId === fid
                    && (c.toPortId === portId || c.toPortId === `${fid}-${portId}`))
                if (!conn) return null
                return pipelineEngine?.getNodeOutput(conn.fromNodeId, conn.fromPortId) ?? null
            },
        })
        const runChain = async (inputTexId: string, isCancelled: () => boolean, filterIds: readonly string[] = params.filters): Promise<{ texId: string; owned: string[] }> => {
            let cur = inputTexId
            const owned: string[] = []
            for (const fid of filterIds) {
                const fNode = graph.nodes.find(n => n.id === fid)
                const op = fNode ? nodeRegistry.get(fNode.type)?.imageOp : undefined
                if (fNode && op) {
                    const size = gpu.getTextureSize?.(cur)
                    const result = await op.apply(fNode, { textureId: cur, width: size?.width ?? w, height: size?.height ?? h }, opCtx(fid, isCancelled))
                    if (result?.textureId) {
                        const replaced = prevByEntry.get(fid)
                        if (replaced) gpu.releaseTexture(replaced.textureId)
                        const rSize = gpu.getTextureSize?.(result.textureId)
                        prevByEntry.set(fid, { textureId: result.textureId, width: rSize?.width ?? w, height: rSize?.height ?? h })
                        cur = result.textureId
                    }
                    continue
                }
                const cgid = resolveFilterGraphId(fid)
                if (!cgid) continue   // not mirrored: pass through
                const out = playbackStore.runFilterGraph(cgid, cur, w, h)
                if (out) { cur = out; owned.push(out) }   // "": no-op
            }
            return { texId: cur, owned }
        }

        // Sheet mode: an entry with applyBatch and a true batchActive(node) is
        // a barrier; ONE applyBatch covers every frame there.
        const batchFids = new Set<string>()
        for (const fid of params.filters) {
            const fNode = graph.nodes.find(n => n.id === fid)
            const op = fNode ? nodeRegistry.get(fNode.type)?.imageOp : undefined
            if (fNode && op?.applyBatch && op.batchActive?.(fNode)) batchFids.add(fid)
        }

        const yieldFrame = () => new Promise<void>(r => setTimeout(r, 0))
        const YIELD_BUDGET_MS = 48

        void (async () => {
            const frames = desc.frames
            let lastYield = Date.now()
            const resultRefs: string[] = []
            const resultHolds: number[] = []
            let failStep = ""
            let skipped = 0

            if (batchFids.size > 0) {
                // Frames are held across a barrier (bounded by the op's frame
                // cap). An unmaterializable frame FAILS the bake: the sheet's
                // panels must align 1:1 with the frames.
                type Segment = { kind: "perFrame"; fids: string[] } | { kind: "batch"; fid: string }
                const segments: Segment[] = []
                {
                    let cur: string[] = []
                    for (const fid of params.filters) {
                        if (batchFids.has(fid)) {
                            if (cur.length > 0) segments.push({ kind: "perFrame", fids: cur })
                            cur = []
                            segments.push({ kind: "batch", fid })
                        } else cur.push(fid)
                    }
                    if (cur.length > 0) segments.push({ kind: "perFrame", fids: cur })
                }
                // Three phases, not one 2N+1 counter ("11/23" read as nonsense
                // for an 11-frame book).
                let progressId = magerie.progress.start("Preparing frames", frames.length)
                const isCancelled = () => magerie.progress.isCancelled(progressId)
                const nextPhase = (label: string, total: number) => {
                    magerie.progress.done(progressId)
                    progressId = magerie.progress.start(label, total)
                }

                interface Held { texId: string; releaseAll: () => void }
                let held: Held[] = []
                const releaseHeld = () => { for (const h of held) h.releaseAll(); held = [] }
                try {
                    const seedFids = segments[0]?.kind === "perFrame" ? segments[0].fids : []
                    for (let i = 0; i < frames.length; i++) {
                        if (isCancelled()) { releaseHeld(); releasePrevResults(); magerie.progress.clear(progressId); return }
                        const mat = materializeImageArrayFrame(frames[i], materializeCtx)
                        if (!mat) throw new Error(`frame ${i + 1} could not be read`)
                        const { texId, owned } = await runChain(mat.textureId, isCancelled, seedFids)
                        held.push({ texId, releaseAll: () => { for (const t of owned) gpu.releaseTexture(t); releaseMaterializedFrame(mat, gpu) } })
                        magerie.progress.update(progressId, i + 1)
                        if (Date.now() - lastYield >= YIELD_BUDGET_MS) { await yieldFrame(); lastYield = Date.now() }
                    }
                    nextPhase("Generating sheet", 0)
                    for (let k = segments[0]?.kind === "perFrame" ? 1 : 0; k < segments.length; k++) {
                        const seg = segments[k]
                        if (isCancelled()) { releaseHeld(); releasePrevResults(); magerie.progress.clear(progressId); return }
                        if (seg.kind === "batch") {
                            const fNode = graph.nodes.find(n => n.id === seg.fid)!
                            const op = nodeRegistry.get(fNode.type)!.imageOp!
                            const inputs = held.map(hh => {
                                const s = gpu.getTextureSize?.(hh.texId)
                                return { textureId: hh.texId, width: s?.width ?? w, height: s?.height ?? h }
                            })
                            const result = await op.applyBatch!(fNode, inputs, opCtx(seg.fid, isCancelled))
                            if (result) {
                                if (result.textureIds.length !== held.length) {
                                    for (const t of result.textureIds) gpu.releaseTexture(t)
                                    throw new Error(`${fNode.label || fNode.type} returned ${result.textureIds.length} frames for ${held.length}`)
                                }
                                releaseHeld()
                                held = result.textureIds.map(t => ({ texId: t, releaseAll: () => gpu.releaseTexture(t) }))
                            }
                        } else {
                            for (let i = 0; i < held.length; i++) {
                                const prev = held[i]
                                const { texId, owned } = await runChain(prev.texId, isCancelled, seg.fids)
                                held[i] = { texId, releaseAll: () => { for (const t of owned) gpu.releaseTexture(t); prev.releaseAll() } }
                                if (Date.now() - lastYield >= YIELD_BUDGET_MS) { await yieldFrame(); lastYield = Date.now() }
                            }
                        }
                    }
                    nextPhase("Saving frames", held.length)
                    for (let i = 0; i < held.length; i++) {
                        if (isCancelled()) { releaseHeld(); releasePrevResults(); magerie.progress.clear(progressId); return }
                        const encoded = gpu.encodeTextureToPng(held[i].texId)
                        if (!encoded) throw new Error(`frame ${i + 1} encode (${w}x${h})`)
                        const bytes = new Uint8Array(encoded).slice().buffer
                        const assetId = generateAssetId("importedImage", "png")
                        handle.stageAsset(assetId, "importedImage", bytes)
                        resultRefs.push(assetRefFor(assetId))
                        resultHolds.push(frames[i].hold && frames[i].hold! > 1 ? frames[i].hold! : 1)
                        magerie.progress.update(progressId, i + 1)
                        if (Date.now() - lastYield >= YIELD_BUDGET_MS) { await yieldFrame(); lastYield = Date.now() }
                    }
                } catch (e) {
                    failStep = (e as Error).message
                } finally {
                    releaseHeld()
                    releasePrevResults()
                }
                if (failStep) { magerie.progress.fail(progressId, `Bake failed - ${failStep}`); return }
                if (resultRefs.length === 0) { magerie.progress.fail(progressId, "Bake failed - no frame could be read"); return }

                const set = (paramKey: string, value: unknown) =>
                    dispatchGraphActionRef.current?.({ type: "paramChange", nodeId, paramKey, value, interim: false })
                set("resultRefs", resultRefs)
                set("resultHolds", resultHolds)
                set("width", w)
                set("height", h)
                set("bakeUpstreamId", upstreamId)
                set("bakeSourceRevision", desc.revision ?? 0)
                set("bakeGraphHash", computeFilterBakeHash(nodeId, graph.nodes, graph.connections, params.filters, signingPortId))
                // lastBakeAt and both descriptors' revision, so an importer's
                // recorded revision matches until the NEXT bake.
                const bakedAt = boardNow()
                set("lastBakeAt", bakedAt)
                magerie.progress.done(progressId)
                onBakeComplete?.(nodeId, {
                    width: w, height: h, revision: bakedAt,
                    frames: resultRefs.map((ref, i) => ({ assetRef: ref, hold: resultHolds[i] })),
                })
                return
            }

            const progressId = magerie.progress.start("Baking frames", frames.length)
            for (let i = 0; i < frames.length; i++) {
                if (magerie.progress.isCancelled(progressId)) {
                    magerie.progress.clear(progressId)
                    releasePrevResults()
                    return   // written assets go to the save's GC
                }
                const mat = materializeImageArrayFrame(frames[i], materializeCtx)
                if (!mat) {
                    // Unhydrated and never saved: skip, don't abort.
                    skipped++
                    magerie.progress.update(progressId, i + 1)
                    continue
                }
                let chain: { texId: string; owned: string[] }
                try {
                    chain = await runChain(mat.textureId, () => magerie.progress.isCancelled(progressId))
                } catch (e) {
                    releaseMaterializedFrame(mat, gpu)
                    failStep = (e as Error).message
                    break
                }
                const { texId, owned } = chain
                const encoded = gpu.encodeTextureToPng(texId)
                for (const t of owned) gpu.releaseTexture(t)
                releaseMaterializedFrame(mat, gpu)
                if (!encoded) { failStep = `frame ${i + 1} encode (${w}x${h})`; break }
                // Copy out of native-owned memory.
                const bytes = new Uint8Array(encoded).slice().buffer
                const assetId = generateAssetId("importedImage", "png")
                handle.stageAsset(assetId, "importedImage", bytes)
                resultRefs.push(assetRefFor(assetId))
                resultHolds.push(frames[i].hold && frames[i].hold! > 1 ? frames[i].hold! : 1)
                magerie.progress.update(progressId, i + 1)
                if (i === 0 || Date.now() - lastYield >= YIELD_BUDGET_MS) {
                    await yieldFrame()
                    lastYield = Date.now()
                }
            }
            releasePrevResults()
            if (failStep) { magerie.progress.fail(progressId, `Bake failed - ${failStep}`); return }
            if (resultRefs.length === 0) { magerie.progress.fail(progressId, "Bake failed - no frame could be read"); return }
            if (skipped > 0) console.warn(`[FrameBake] ${skipped} frame(s) could not be materialized and were skipped`)

            const set = (paramKey: string, value: unknown) =>
                dispatchGraphActionRef.current?.({ type: "paramChange", nodeId, paramKey, value, interim: false })
            set("resultRefs", resultRefs)
            set("resultHolds", resultHolds)
            set("width", w)
            set("height", h)
            set("bakeUpstreamId", upstreamId)
            set("bakeSourceRevision", desc.revision ?? 0)
            // Stale cue, shared with the node body.
            set("bakeGraphHash", computeFilterBakeHash(nodeId, graph.nodes, graph.connections, params.filters, signingPortId))
            const bakedAt = boardNow()
            set("lastBakeAt", bakedAt)
            magerie.progress.done(progressId)
            // Directly: getNodeOutput still returns the PRE-bake output.
            onBakeComplete?.(nodeId, {
                width: w, height: h, revision: bakedAt,
                frames: resultRefs.map((ref, i) => ({ assetRef: ref, hold: resultHolds[i] })),
            })
        })()
    }, [graphRef, dispatchGraphActionRef, docHandleRef, pipelineEngine, playbackStore, resolveFilterGraphId, onBakeComplete])

    return { handleFrameBakeFromNode }
}
