// The textures behind the board's `maskTexture` wrappers for masked Frame
// groups. `buildMaskCoverage` is the raster's own function, so the board
// clips exactly where the export does; this is when to rebuild and release.

import { useEffect, useMemo, useRef } from "react"
import { buildMaskCoverage, translateAnchors } from "../../vector"
import type { ResolvedMask } from "../../vector"

/** VectorPenOverlay's FRAME_CLIP_INSET: the wrapper covers the CLIP BOX. */
const CLIP_INSET = 1

/** Deep zoom would ask for zoom-sized textures; past this the mask softens. */
const MAX_COVERAGE_SIDE = 4096

export interface FrameMaskTextures {
    /** `${frameId}:${maskGroupId}` -> coverage texture id. */
    get(frameId: string, maskGroupId: string): string | undefined
}

/** Changes only when the coverage would. */
export function maskCoverageKey(masks: ResolvedMask[]): string {
    let out = ""
    for (const m of masks) {
        out += m.mode + (m.inverted ? "i" : "") + (m.opacity ?? 1).toFixed(3) + "|"
        if (m.transform) out += m.transform.map(v => v.toFixed(2)).join(",") + "|"
        for (const a of m.anchors) {
            out += a.x.toFixed(2) + "," + a.y.toFixed(2) + ","
                + a.inDx.toFixed(2) + "," + a.inDy.toFixed(2) + ","
                + a.outDx.toFixed(2) + "," + a.outDy.toFixed(2) + ";"
        }
        out += "/"
    }
    return out
}

/** Shared with the native playback lane, so both build the same texture.
 *  Null without a GPU or with a degenerate box; the caller releases it. */
export function buildFrameMaskCoverage(
    masks: ResolvedMask[],
    /** The FRAME rect; the inset is applied here. */
    rect: { width: number; height: number },
    deviceScale: number,
): string | null {
    const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
    if (!gpu || typeof gpu.renderVectorPathsToTexture !== "function") return null
    const boxW = Math.max(0, rect.width - CLIP_INSET * 2)
    const boxH = Math.max(0, rect.height - CLIP_INSET * 2)
    if (boxW <= 0 || boxH <= 0) return null
    const sideCap = Math.min(
        MAX_COVERAGE_SIDE / Math.max(1, boxW),
        MAX_COVERAGE_SIDE / Math.max(1, boxH),
    )
    const s = Math.min(deviceScale, sideCap)
    const texW = Math.max(1, Math.round(boxW * s))
    const texH = Math.max(1, Math.round(boxH * s))
    // Frame-local to clip-box-local: rebase, then shift.
    const local = masks.map(m => ({ ...m, anchors: translateAnchors(m.anchors, -CLIP_INSET, -CLIP_INSET) }))
    return buildMaskCoverage(gpu as never, local, texW, texH, s) ?? null
}

/** So an animated zoom does not rebuild per fractional tick. */
export function quantizeCoverageScale(deviceScale: number): number {
    return Math.max(0.1, Math.round(deviceScale * 4) / 4)
}

/** Rebuilt on mask geometry, box size or device scale; a superseded set is
 *  released at once, everything on unmount. */
export function useFrameMaskTextures(
    /** frameId -> (innermost masked group id -> masks resolved at this tick). */
    frameMasks: Map<string, Map<string, ResolvedMask[]>> | undefined,
    frameClips: Map<string, { x: number; y: number; width: number; height: number }> | undefined,
    deviceScale: number,
    /** The playback lane's epoch: a stop rebuilds even at the same pose,
     *  since the lane released its texture. */
    keySalt = "",
): FrameMaskTextures {
    const scale = quantizeCoverageScale(deviceScale)

    const key = useMemo(() => {
        if (!frameMasks || frameMasks.size === 0) return ""
        let out = `s${scale}|${keySalt}|`
        for (const [frameId, groupsForFrame] of frameMasks) {
            const rect = frameClips?.get(frameId)
            out += frameId + "@" + (rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : "none") + "|"
            for (const [groupId, masks] of groupsForFrame) out += groupId + ":" + maskCoverageKey(masks) + "|"
        }
        return out
    }, [frameMasks, frameClips, scale, keySalt])

    const built = useMemo(() => {
        const map = new Map<string, string>()
        if (!key) return map
        for (const [frameId, groupsForFrame] of frameMasks ?? []) {
            const rect = frameClips?.get(frameId)
            // Non-clipping frames have no box to mask against yet.
            if (!rect) continue
            for (const [groupId, masks] of groupsForFrame) {
                const tex = buildFrameMaskCoverage(masks, rect, scale)
                if (tex) map.set(`${frameId}:${groupId}`, tex)
            }
        }
        return map
    }, [key])   // eslint-disable-line react-hooks/exhaustive-deps

    // Keyed on map identity: a re-render with the same map releases nothing.
    const liveRef = useRef(built)
    liveRef.current = built
    useEffect(() => {
        const owned = built
        return () => {
            const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
            if (!gpu) return
            for (const id of owned.values()) gpu.releaseTexture(id)
        }
    }, [built])

    return useMemo(() => ({
        get: (frameId: string, maskGroupId: string) => liveRef.current.get(`${frameId}:${maskGroupId}`),
    }), [])
}
