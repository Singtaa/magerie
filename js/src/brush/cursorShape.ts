import type { ShapeFootprint, ShapeOutline } from "./types"
// A shape texture's outline for the brush cursor: the 50%-of-max level set of
// the mask, by marching squares on a downsampled grid. The stamp kernel reads
// RED as the mask, but GREEN is sampled: grayscale assets make them equal, and
// green survives the Windows RGBA / Mac BGRA readback difference. Cached per
// texture content, so the readback stall happens once per shape, not per size.
// The same field gives getShapeFootprint, the tip's core and reach, which
// size the thumbnail stroke (node-graph's strokeScaleFor).

/** Cells per axis: keeps small features at ~3k cells. */
const GRID = 56
/** A larger Shape texture is read through a GPU downsize to this side: the
 *  readback of a 4096 one held the main thread 15-25 ms for a 57x57 grid
 *  (#1310). Bilinear, so the outline is filtered rather than point-sampled. */
const READ_MAX_SIDE = 1024
/** Shorter loops are specks (sprays make dozens), dropped for legibility. */
const MIN_LOOP_POINTS = 6
/** Beyond this total, loops are decimated 2:1. */
const MAX_TOTAL_POINTS = 700

const outlineCache = new Map<string, ShapeOutline | null>()
const OUTLINE_CACHE_LIMIT = 8

/** A Shape port fed by a painted Image hands over a texture that strokes
 *  repaint in place under the same id (#493), so the cache key carries the
 *  canvas content revision. A texture no canvas owns (-1) never repaints in
 *  place, so its id alone is enough. A caller memoizing on the outline keys
 *  on this too. */
export function shapeContentKey(textureId: string): string {
    const rev = typeof magerie === "undefined" ? -1 : magerie.canvas?.contentRevisionForTexture?.(textureId) ?? -1
    return rev >= 0 ? `${textureId}@${rev}` : `${textureId}@static`
}

/** null when the texture can't be read back or has no coverage: callers fall
 *  back to the circle. */
export function getShapeOutline(textureId: string): ShapeOutline | null {
    const key = shapeContentKey(textureId)
    const cached = outlineCache.get(key)
    if (cached !== undefined) {
        outlineCache.delete(key)
        outlineCache.set(key, cached)
        return cached
    }
    const outline = buildOutline(textureId)
    outlineCache.set(key, outline)
    while (outlineCache.size > OUTLINE_CACHE_LIMIT) {
        const oldest = outlineCache.keys().next().value
        if (oldest === undefined) break
        outlineCache.delete(oldest)
    }
    return outline
}

/** The mask on a (GRID+1)^2 grid over the dab quad, 0-255. */
function sampleShapeField(textureId: string): { field: Float32Array; maxVal: number } | null {
    if (typeof magerie === "undefined" || !magerie.gpu) return null
    const gpu = magerie.gpu
    let pixels: ReturnType<NonNullable<typeof magerie.gpu>["readbackTexture"]>
    try {
        const size = gpu.getTextureSize(textureId)
        const side = size ? Math.max(size.width, size.height) : 0
        if (size && side > READ_MAX_SIDE) {
            const k = READ_MAX_SIDE / side
            const small = gpu.resizeTexture(textureId, Math.max(2, Math.round(size.width * k)), Math.max(2, Math.round(size.height * k)))
            if (!small) return null
            try {
                pixels = gpu.readbackTexture(small)
            } finally {
                gpu.releaseTexture(small)
            }
        } else {
            pixels = gpu.readbackTexture(textureId)
        }
    } catch {
        return null
    }
    if (!pixels || pixels.width < 2 || pixels.height < 2) return null

    const M = GRID + 1
    const field = new Float32Array(M * M)
    let maxVal = 0
    for (let j = 0; j < M; j++) {
        const py = Math.min(pixels.height - 1, Math.round((j / GRID) * (pixels.height - 1)))
        for (let i = 0; i < M; i++) {
            const px = Math.min(pixels.width - 1, Math.round((i / GRID) * (pixels.width - 1)))
            const v = pixels.data[(py * pixels.width + px) * 4 + 1]
            field[j * M + i] = v
            if (v > maxVal) maxVal = v
        }
    }
    return { field, maxVal }
}

/**
 * Where a tip's faint edge still shows: a picker thumbnail draws the tip's
 * alpha as white over the tile's dark ground (about sRGB 36, L* 14). One
 * just-noticeable step there (CIE delta-L* 2) is about sRGB 40, which white
 * reaches at about 2% opacity: 5 of 255. Fainter than that, a halo is not
 * on screen, so it gets no room.
 */
const REACH_LEVEL = 5

const coreCache = new Map<string, ShapeFootprint | null>()
const CORE_CACHE_LIMIT = 32

/**
 * A hard tip's reach is its core; a glow's halo or a soft falloff reaches
 * well past it. Null when the texture can't be read back or lays no core.
 * Cached per texture content.
 */
export function getShapeFootprint(textureId: string): ShapeFootprint | null {
    const key = shapeContentKey(textureId)
    const cached = coreCache.get(key)
    if (cached !== undefined) return cached
    const sampled = sampleShapeField(textureId)
    let fp: ShapeFootprint | null = null
    if (sampled) {
        let core = 0, reach = 0
        for (const v of sampled.field) {
            if (v >= 128) core++
            if (v >= REACH_LEVEL) reach++
        }
        if (core > 0) fp = { core: core / sampled.field.length, reach: reach / sampled.field.length }
    }
    coreCache.set(key, fp)
    while (coreCache.size > CORE_CACHE_LIMIT) {
        const oldest = coreCache.keys().next().value
        if (oldest === undefined) break
        coreCache.delete(oldest)
    }
    return fp
}

function buildOutline(textureId: string): ShapeOutline | null {
    const sampled = sampleShapeField(textureId)
    if (!sampled) return null
    const { field, maxVal } = sampled
    const M = GRID + 1
    if (maxVal < 16) return null
    const t = maxVal * 0.5

    type Pt = { x: number; y: number }
    const segs: Array<[Pt, Pt]> = []
    const lerpEdge = (x0: number, y0: number, v0: number, x1: number, y1: number, v1: number): Pt => {
        const f = v1 === v0 ? 0.5 : (t - v0) / (v1 - v0)
        return { x: x0 + (x1 - x0) * f, y: y0 + (y1 - y0) * f }
    }
    for (let j = 0; j < GRID; j++) {
        for (let i = 0; i < GRID; i++) {
            const v00 = field[j * M + i], v10 = field[j * M + i + 1]
            const v01 = field[(j + 1) * M + i], v11 = field[(j + 1) * M + i + 1]
            let code = 0
            if (v00 >= t) code |= 1
            if (v10 >= t) code |= 2
            if (v11 >= t) code |= 4
            if (v01 >= t) code |= 8
            if (code === 0 || code === 15) continue
            const x = i, y = j
            const top = () => lerpEdge(x, y, v00, x + 1, y, v10)
            const right = () => lerpEdge(x + 1, y, v10, x + 1, y + 1, v11)
            const bottom = () => lerpEdge(x, y + 1, v01, x + 1, y + 1, v11)
            const left = () => lerpEdge(x, y, v00, x, y + 1, v01)
            switch (code) {
                case 1: case 14: segs.push([left(), top()]); break
                case 2: case 13: segs.push([top(), right()]); break
                case 3: case 12: segs.push([left(), right()]); break
                case 4: case 11: segs.push([right(), bottom()]); break
                case 5: segs.push([left(), top()]); segs.push([right(), bottom()]); break
                case 6: case 9: segs.push([top(), bottom()]); break
                case 7: case 8: segs.push([left(), bottom()]); break
                case 10: segs.push([top(), right()]); segs.push([left(), bottom()]); break
            }
        }
    }
    if (segs.length === 0) return null

    // Chain segments by quantized endpoint until each loop closes or dead-ends
    // (open chains are kept).
    const key = (p: Pt) => `${Math.round(p.x * 8)},${Math.round(p.y * 8)}`
    const byPoint = new Map<string, number[]>()
    segs.forEach((s, idx) => {
        for (const p of s) {
            const k = key(p)
            const arr = byPoint.get(k)
            if (arr) arr.push(idx)
            else byPoint.set(k, [idx])
        }
    })
    const used = new Uint8Array(segs.length)
    const loops: Pt[][] = []
    for (let start = 0; start < segs.length; start++) {
        if (used[start]) continue
        used[start] = 1
        const loop: Pt[] = [segs[start][0], segs[start][1]]
        let guard = segs.length + 2
        while (guard-- > 0) {
            const tail = loop[loop.length - 1]
            const candidates = byPoint.get(key(tail)) ?? []
            let advanced = false
            for (const idx of candidates) {
                if (used[idx]) continue
                const [a, b] = segs[idx]
                const next = key(a) === key(tail) ? b : key(b) === key(tail) ? a : null
                if (!next) continue
                used[idx] = 1
                loop.push(next)
                advanced = true
                break
            }
            if (!advanced) break
            if (key(loop[loop.length - 1]) === key(loop[0])) break
        }
        if (loop.length >= MIN_LOOP_POINTS) loops.push(loop)
    }
    if (loops.length === 0) return null

    loops.sort((a, b) => b.length - a.length)
    let total = loops.reduce((n, l) => n + l.length, 0)
    const stride = total > MAX_TOTAL_POINTS ? 2 : 1
    const out: ShapeOutline = []
    total = 0
    for (const loop of loops) {
        if (total >= MAX_TOTAL_POINTS) break
        const pts = new Float32Array(Math.ceil(loop.length / stride) * 2)
        let n = 0
        for (let idx = 0; idx < loop.length; idx += stride) {
            pts[n++] = loop[idx].x / GRID - 0.5
            pts[n++] = loop[idx].y / GRID - 0.5
        }
        out.push(pts.subarray(0, n) as Float32Array)
        total += n / 2
    }
    return out.length > 0 ? out : null
}

/** flipX, then roundness, then rotation (radians), in the stamp kernel's
 *  order. Never mutates the cached outline. */
export function transformOutline(
    outline: ShapeOutline,
    opts: { roundness?: number; rotation?: number; flipX?: boolean }
): ShapeOutline {
    const roundness = opts.roundness ?? 1
    const rotation = opts.rotation ?? 0
    const flip = opts.flipX ? -1 : 1
    if (roundness >= 0.999 && rotation === 0 && flip === 1) return outline
    const cos = Math.cos(rotation)
    const sin = Math.sin(rotation)
    return outline.map(loop => {
        const outPts = new Float32Array(loop.length)
        for (let idx = 0; idx < loop.length; idx += 2) {
            const x = loop[idx] * flip
            const y = loop[idx + 1] * roundness
            outPts[idx] = x * cos - y * sin
            outPts[idx + 1] = x * sin + y * cos
        }
        return outPts
    })
}
