import type { LiveFrameDeps, LiveFrameRunner, LiveTransitionDeps } from "./types"
import { decodeRegionRef, runRegionStep } from "../video"
// The main-thread half of the frame service: per frame of a live-filtered
// clip, run the ref's steps (newline-joined; the engine never interprets
// them) and complete the request. A step is a filtered video's board region
// (#1060, video/videoFilters.ts).
//
// The source texture is ENGINE-owned, never released here. Intermediates and
// the output are released AFTER completing: completeLiveFrame retains the
// output synchronously.

/** Returns the input when everything passed through. Intermediates go into
 *  the CALLER-OWNED `owned` AS CREATED, so a throw mid-chain leaks none. A
 *  ref that is not a region passes the frame through. */
export function runFilterChain(
    runner: LiveFrameRunner,
    refs: readonly string[],
    inputTextureId: string,
    width: number,
    height: number,
    owned: string[],
    /** Clip time, so trims and speed behave like footage. Omitted: the
     *  global clock. */
    timeOverride?: number,
): string {
    let current = inputTextureId
    for (const ref of refs) {
        const region = decodeRegionRef(ref)
        if (!region) continue
        const out = runRegionStep((...run) => runner.runRegion(...run), region, current, width, height, timeOverride ?? 0)
        if (out) { owned.push(out); current = conformToFrame(out, width, height, owned) }
    }
    return conformToFrame(current, width, height, owned)
}

/** The compositor STRETCHES the output onto the clip rect, so a wrong-sized
 *  one (a generator with fixed dims, a resize) is placed 1:1, CENTERED, into
 *  a frame-sized texture. Same size passes through (one getTextureSize). */
export function conformToFrame(finalId: string, width: number, height: number, owned: string[]): string {
    const gpu = magerie.gpu
    if (!gpu) return finalId
    const size = gpu.getTextureSize(finalId)
    if (!size || (size.width === width && size.height === height)) return finalId
    const framed = gpu.createBlankTexture(width, height, 0, 0, 0, 0)
    if (!framed) return finalId
    owned.push(framed)
    const w = Math.min(size.width, width)
    const h = Math.min(size.height, height)
    const dx = Math.max(0, Math.round((width - size.width) / 2))
    const dy = Math.max(0, Math.round((height - size.height) / 2))
    const sx = Math.max(0, Math.round((size.width - width) / 2))
    const sy = Math.max(0, Math.round((size.height - height) / 2))
    gpu.blitTexture(framed, finalId, dx, dy, sx, sy, w, h, 0, 1.0)
    return framed
}

/** The local clock is progress * durationSec, so time nodes animate across
 *  the window. Never throws; "" degrades the frame to a plain dissolve. */
export function serveTransitionFrame(
    deps: LiveTransitionDeps,
    requestId: number,
    graphRef: string,
    srcOutgoingId: string,
    srcIncomingId: string,
    progress: number,
    durationSec: number,
    width: number,
    height: number,
): void {
    const runner = deps.runner()
    if (!runner || width <= 0 || height <= 0) { deps.complete(requestId, ""); return }
    const owned: string[] = []
    try {
        const cgid = deps.resolveChildGraphId(graphRef)
        const iface = deps.resolveTransitionInterface(graphRef)
        if (!cgid || !iface) { deps.complete(requestId, ""); return }
        const out = runner.runTransitionGraph(
            cgid, srcOutgoingId, srcIncomingId,
            iface.outNodeId, iface.inNodeId, iface.progressNodeId,
            progress, width, height, progress * durationSec)
        if (!out) { deps.complete(requestId, ""); return }
        owned.push(out)
        deps.complete(requestId, conformToFrame(out, width, height, owned))
    } catch {
        deps.complete(requestId, "")
    } finally {
        // Safe post-complete: the engine retained the output synchronously.
        for (const id of owned) deps.releaseTexture(id)
    }
}

/** Never throws: a broken filter degrades the frame, not the provider. */
export function serveLiveFrame(
    deps: LiveFrameDeps,
    requestId: number,
    ref: string,
    sourceTextureId: string,
    clipTimeSec: number,
    width: number,
    height: number,
): void {
    const runner = deps.runner()
    if (!runner || width <= 0 || height <= 0) { deps.complete(requestId, ""); return }
    const owned: string[] = []
    try {
        const finalId = runFilterChain(runner, ref.split("\n"), sourceTextureId, width, height, owned, clipTimeSec)
        deps.complete(requestId, finalId)
    } catch {
        deps.complete(requestId, "")
    } finally {
        // Safe post-complete: the engine retained the output synchronously.
        for (const id of owned) deps.releaseTexture(id)
    }
}
