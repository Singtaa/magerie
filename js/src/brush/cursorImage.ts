import type { ShapeOutline } from "./types"
// RGBA bitmaps for the hardware brush cursor (magerie.setCustomCursor).


/** Logical px. Larger brushes use the software ring + the precise cursor. */
export const MAX_HARDWARE_CURSOR_SIZE = 128

/** Logical px. Smaller brushes show only the precise cursor. */
export const MIN_HARDWARE_CURSOR_SIZE = 4

interface CursorCacheEntry {
    buffer: ArrayBuffer
    size: number
    pixelScale: number
}

let cachedEntry: CursorCacheEntry | null = null

/**
 * A white ring (visible on dark canvases) with a dark halo outside it
 * (visible on light ones). Cached for the last inputs.
 *
 * @param diameter Logical px.
 * @param pixelScale Buffer px per logical px. Windows draws the HCURSOR 1:1
 *   in device px, so pass getDevicePixelRatio() there or the ring shrinks by
 *   the display scale; macOS sizes it in points, so 1.
 * @returns size and hotspot in buffer px.
 */
export function generateBrushCursorImage(diameter: number, pixelScale: number = 1): {
    buffer: ArrayBuffer
    size: number
    hotspot: number
} {
    const logical = Math.max(MIN_HARDWARE_CURSOR_SIZE, Math.min(diameter, MAX_HARDWARE_CURSOR_SIZE))
    const s = Math.max(0.5, pixelScale)
    const size = Math.max(2, Math.round(logical * s))

    if (cachedEntry && cachedEntry.size === size && cachedEntry.pixelScale === s) {
        return { buffer: cachedEntry.buffer, size, hotspot: Math.floor(size / 2) }
    }

    const buffer = new ArrayBuffer(size * size * 4)
    const pixels = new Uint8Array(buffer)

    const cx = size / 2
    const cy = size / 2
    // 1.5 logical px of margin for the dark ring and its AA.
    const whiteRadius = (size - 3 * s) / 2
    const darkRadius = whiteRadius + s
    // Only the band [whiteRadius - s, darkRadius + s] has any alpha, and the
    // buffer starts zeroed, so each row visits the band's two spans and skips
    // the hole (#911: a full size x size loop cost ~20 ms at 252 px in
    // QuickJS, on every size change). The hole is shrunk by a pixel each side
    // and the per-pixel maths is unchanged, so the bitmap is byte-identical.
    const rIn = whiteRadius - s
    const rOut = darkRadius + s

    for (let y = 0; y < size; y++) {
        const dy0 = y + 0.5 - cy
        const o2 = rOut * rOut - dy0 * dy0
        if (o2 <= 0) continue
        const ox = Math.sqrt(o2)
        const xLo = Math.max(0, Math.floor(cx - ox - 0.5))
        const xHi = Math.min(size - 1, Math.ceil(cx + ox - 0.5))
        const i2 = rIn > 0 ? rIn * rIn - dy0 * dy0 : 0
        const ix = i2 > 0 ? Math.sqrt(i2) : 0
        const holeLo = Math.ceil(cx - ix - 0.5) + 1
        const holeHi = Math.floor(cx + ix - 0.5) - 1
        for (let x = xLo; x <= xHi; x++) {
            if (x === holeLo && holeLo <= holeHi) x = holeHi + 1
            const dx = x + 0.5 - cx
            const dy = y + 0.5 - cy
            const dist = Math.sqrt(dx * dx + dy * dy)

            const whiteEdge = Math.abs(dist - whiteRadius)
            const whiteAlpha = whiteEdge < s ? (1.0 - whiteEdge / s) * 0.9 : 0

            const darkEdge = Math.abs(dist - darkRadius)
            const darkAlpha = darkEdge < s ? (1.0 - darkEdge / s) * 0.6 : 0

            // White over dark, straight alpha.
            const outAlpha = whiteAlpha + darkAlpha * (1 - whiteAlpha)
            if (outAlpha > 0) {
                const c = Math.round((255 * whiteAlpha) / outAlpha)
                const idx = (y * size + x) * 4
                pixels[idx] = c
                pixels[idx + 1] = c
                pixels[idx + 2] = c
                pixels[idx + 3] = Math.round(outAlpha * 255)
            }
        }
    }

    cachedEntry = { buffer, size, pixelScale: s }
    return { buffer, size, hotspot: Math.floor(size / 2) }
}

export function clearCursorImageCache(): void {
    cachedEntry = null
    cachedShapeEntry = null
    cachedEyedropper = null
    cachedPrecise = null
}

// Eyedropper cursor (Alt held with a paint tool)

/** Logical px; the tip is the hotspot, at the bottom left. */
const EYEDROPPER_SIZE = 24
const EYEDROPPER_TIP = { x: 2, y: 22 }
// Tip, tube, collar (across the tube) and bulb as capsules:
// [x0, y0, x1, y1, radius], logical px.
const EYEDROPPER_PARTS: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [2.4, 21.6, 5, 19, 1.0],
    [5, 19, 12, 12, 1.7],
    [11.5, 9.5, 14.5, 12.5, 1.6],
    [15, 9, 19, 5, 3.0],
]
/** Logical px of dark outline around the white body. */
const EYEDROPPER_OUTLINE = 1.25

let cachedEyedropper: { buffer: ArrayBuffer; size: number; pixelScale: number } | null = null

/** One capsule as a closed SVG path: the two sides and the two end caps. */
function capsulePath([x0, y0, x1, y1, r]: readonly [number, number, number, number, number], grow: number): string {
    const len = Math.hypot(x1 - x0, y1 - y0) || 1
    const rr = r + grow
    const nx = (-(y1 - y0) / len) * rr, ny = ((x1 - x0) / len) * rr
    const p = (x: number, y: number) => `${x.toFixed(2)},${y.toFixed(2)}`
    return `M ${p(x0 + nx, y0 + ny)} L ${p(x1 + nx, y1 + ny)} ` +
        `A ${rr.toFixed(2)},${rr.toFixed(2)} 0 0,0 ${p(x1 - nx, y1 - ny)} L ${p(x0 - nx, y0 - ny)} ` +
        `A ${rr.toFixed(2)},${rr.toFixed(2)} 0 0,0 ${p(x0 + nx, y0 + ny)} Z`
}

/**
 * The eyedropper as two filled paths, for drawing it in the frame where an OS
 * cursor cannot be seen (a pen on Windows hides the OS cursor, #911). The same
 * capsules as generateEyedropperCursorImage: `body` is the white shape, `halo`
 * the same capsules grown by the dark outline. Logical px; the tip is the
 * hotspot.
 */
export function eyedropperCursorPaths(): { body: string; halo: string; size: number; tipX: number; tipY: number } {
    return {
        body: EYEDROPPER_PARTS.map(part => capsulePath(part, 0)).join(" "),
        halo: EYEDROPPER_PARTS.map(part => capsulePath(part, EYEDROPPER_OUTLINE)).join(" "),
        size: EYEDROPPER_SIZE,
        tipX: EYEDROPPER_TIP.x,
        tipY: EYEDROPPER_TIP.y,
    }
}

function capsuleDistance(px: number, py: number, [x0, y0, x1, y1, r]: readonly [number, number, number, number, number]): number {
    const vx = x1 - x0, vy = y1 - y0
    const t = Math.max(0, Math.min(1, ((px - x0) * vx + (py - y0) * vy) / (vx * vx + vy * vy)))
    return Math.hypot(px - (x0 + vx * t), py - (y0 + vy * t)) - r
}

/**
 * A white eyedropper with a dark outline, like the brush ring. Same
 * pixelScale rule as generateBrushCursorImage.
 * @returns size and hotspot in buffer px.
 */
export function generateEyedropperCursorImage(pixelScale: number = 1): {
    buffer: ArrayBuffer
    size: number
    hotspotX: number
    hotspotY: number
} {
    const s = Math.max(0.5, pixelScale)
    const size = Math.round(EYEDROPPER_SIZE * s)
    const hotspot = { hotspotX: Math.floor(EYEDROPPER_TIP.x * s), hotspotY: Math.floor(EYEDROPPER_TIP.y * s) }
    if (cachedEyedropper && cachedEyedropper.pixelScale === s) return { buffer: cachedEyedropper.buffer, size, ...hotspot }

    const buffer = new ArrayBuffer(size * size * 4)
    const pixels = new Uint8Array(buffer)
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const lx = (x + 0.5) / s
            const ly = (y + 0.5) / s
            let d = Infinity
            for (const part of EYEDROPPER_PARTS) d = Math.min(d, capsuleDistance(lx, ly, part))
            // Coverage over one buffer px of edge.
            const white = Math.max(0, Math.min(1, 0.5 - d * s))
            const dark = Math.max(0, Math.min(1, 0.5 - (d - EYEDROPPER_OUTLINE) * s)) * 0.85
            const outAlpha = white + dark * (1 - white)
            if (outAlpha <= 0) continue
            const c = Math.round((255 * white) / outAlpha)
            const idx = (y * size + x) * 4
            pixels[idx] = c
            pixels[idx + 1] = c
            pixels[idx + 2] = c
            pixels[idx + 3] = Math.round(outAlpha * 255)
        }
    }
    cachedEyedropper = { buffer, size, pixelScale: s }
    return { buffer, size, ...hotspot }
}

// Precise cursor: a brush too small for a ring, or a big one's centre.

/** Logical px; the centre is the hotspot. Four ticks around an open centre,
 *  so the pixel being painted stays visible: the OS crosshair is thick and
 *  big beside a 1-3 px brush. */
const PRECISE_SIZE = 13
const PRECISE_C = PRECISE_SIZE / 2
const PRECISE_GAP = 2
const PRECISE_REACH = 5.5
const PRECISE_PARTS: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [PRECISE_C - PRECISE_REACH, PRECISE_C, PRECISE_C - PRECISE_GAP, PRECISE_C, 0.5],
    [PRECISE_C + PRECISE_GAP, PRECISE_C, PRECISE_C + PRECISE_REACH, PRECISE_C, 0.5],
    [PRECISE_C, PRECISE_C - PRECISE_REACH, PRECISE_C, PRECISE_C - PRECISE_GAP, 0.5],
    [PRECISE_C, PRECISE_C + PRECISE_GAP, PRECISE_C, PRECISE_C + PRECISE_REACH, 0.5],
]
const PRECISE_OUTLINE = 0.9

let cachedPrecise: { buffer: ArrayBuffer; size: number; pixelScale: number } | null = null

/** The precise cursor as two filled paths, for the frame under a Windows pen
 *  (#911): `body` white, `halo` dark. Logical px; the centre is the hotspot. */
export function preciseCursorPaths(): { body: string; halo: string; size: number } {
    return {
        body: PRECISE_PARTS.map(part => capsulePath(part, 0)).join(" "),
        halo: PRECISE_PARTS.map(part => capsulePath(part, PRECISE_OUTLINE)).join(" "),
        size: PRECISE_SIZE,
    }
}

/**
 * The precise cursor's bitmap: thin white ticks with the ring's dark halo.
 * Same pixelScale rule as generateBrushCursorImage. An odd buffer width, so
 * the hotspot is a pixel's centre at every scale.
 * @returns size and hotspot in buffer px.
 */
export function generatePreciseCursorImage(pixelScale: number = 1): {
    buffer: ArrayBuffer
    size: number
    hotspot: number
} {
    const s = Math.max(0.5, pixelScale)
    const size = 2 * Math.round((PRECISE_SIZE * s - 1) / 2) + 1
    const hotspot = Math.floor(size / 2)
    if (cachedPrecise && cachedPrecise.pixelScale === s) return { buffer: cachedPrecise.buffer, size, hotspot }

    const buffer = new ArrayBuffer(size * size * 4)
    const pixels = new Uint8Array(buffer)
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const lx = PRECISE_C + (x + 0.5 - size / 2) / s
            const ly = PRECISE_C + (y + 0.5 - size / 2) / s
            let d = Infinity
            for (const part of PRECISE_PARTS) d = Math.min(d, capsuleDistance(lx, ly, part))
            const white = Math.max(0, Math.min(1, 0.5 - d * s)) * 0.9
            const dark = Math.max(0, Math.min(1, 0.5 - (d - PRECISE_OUTLINE) * s)) * 0.6
            const outAlpha = white + dark * (1 - white)
            if (outAlpha <= 0) continue
            const c = Math.round((255 * white) / outAlpha)
            const idx = (y * size + x) * 4
            pixels[idx] = c
            pixels[idx + 1] = c
            pixels[idx + 2] = c
            pixels[idx + 3] = Math.round(outAlpha * 255)
        }
    }
    cachedPrecise = { buffer, size, pixelScale: s }
    return { buffer, size, hotspot }
}

// Shape-outline hardware cursor

interface ShapeCursorCacheEntry {
    buffer: ArrayBuffer
    size: number
    pixelScale: number
    outline: ShapeOutline
}

let cachedShapeEntry: ShapeCursorCacheEntry | null = null

/**
 * The circle cursor's treatment drawn along a shape outline. Splats along each
 * segment (cost scales with the perimeter, not the area). Cached by
 * (diameter, pixelScale, outline identity).
 *
 * A splat's alpha falls with distance from its centre, so a pixel takes its
 * nearest splat's value: the splats keep only the nearest squared distance
 * and each pixel takes one root at the end (#912: a root per pixel per splat
 * cost 5-25 ms a size change at 200% in QuickJS, now 2-12 ms). The bitmap is
 * byte-identical to the per-splat maxima (7560 shape, scale and size cases).
 *
 * @param outline Transformed loops, dab-quad space [-0.5, 0.5].
 */
export function generateShapeCursorImage(
    diameter: number,
    pixelScale: number,
    outline: ShapeOutline
): { buffer: ArrayBuffer; size: number; hotspot: number } {
    const logical = Math.max(MIN_HARDWARE_CURSOR_SIZE, Math.min(diameter, MAX_HARDWARE_CURSOR_SIZE))
    const s = Math.max(0.5, pixelScale)
    const size = Math.max(2, Math.round(logical * s))

    if (cachedShapeEntry && cachedShapeEntry.size === size &&
        cachedShapeEntry.pixelScale === s && cachedShapeEntry.outline === outline) {
        return { buffer: cachedShapeEntry.buffer, size, hotspot: Math.floor(size / 2) }
    }

    const near = new Float64Array(size * size).fill(Infinity)
    const c = size / 2
    // The circle's margin, so the halo isn't clipped at the bitmap edge.
    const scale = size - 3 * s

    const rWhite = 0.8 * s
    const rDark = 1.6 * s
    const step = 0.45 * s
    const splat = (px: number, py: number) => {
        const x0 = Math.max(0, Math.floor(px - rDark))
        const x1 = Math.min(size - 1, Math.ceil(px + rDark))
        const y0 = Math.max(0, Math.floor(py - rDark))
        const y1 = Math.min(size - 1, Math.ceil(py + rDark))
        for (let y = y0; y <= y1; y++) {
            const dy = y + 0.5 - py
            const dy2 = dy * dy
            const row = y * size
            for (let x = x0; x <= x1; x++) {
                const dx = x + 0.5 - px
                const d2 = dx * dx + dy2
                if (d2 < near[row + x]) near[row + x] = d2
            }
        }
    }

    for (const loop of outline) {
        const n = loop.length / 2
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n
            const ax = c + loop[i * 2] * scale
            const ay = c + loop[i * 2 + 1] * scale
            const bx = c + loop[j * 2] * scale
            const by = c + loop[j * 2 + 1] * scale
            const len = Math.hypot(bx - ax, by - ay)
            // Loops close implicitly; on an open chain a long closing jump
            // would draw a stray chord.
            if (j === 0 && len > size * 0.25) continue
            const samples = Math.max(1, Math.ceil(len / step))
            for (let k = 0; k <= samples; k++) {
                const t = k / samples
                splat(ax + (bx - ax) * t, ay + (by - ay) * t)
            }
        }
    }

    const buffer = new ArrayBuffer(size * size * 4)
    const pixels = new Uint8Array(buffer)
    const rDark2 = rDark * rDark
    for (let i = 0; i < size * size; i++) {
        const d2 = near[i]
        if (d2 >= rDark2) continue
        const d = Math.sqrt(d2)
        // float32, as the per-splat maxima were stored.
        const wa = Math.fround(Math.max(0, 1 - d / rWhite) * 0.9)
        const da = Math.fround(Math.max(0, 1 - d / rDark) * 0.6)
        const outAlpha = wa + da * (1 - wa)
        if (outAlpha > 0) {
            const col = Math.round((255 * wa) / outAlpha)
            pixels[i * 4] = col
            pixels[i * 4 + 1] = col
            pixels[i * 4 + 2] = col
            pixels[i * 4 + 3] = Math.round(outAlpha * 255)
        }
    }

    cachedShapeEntry = { buffer, size, pixelScale: s, outline }
    return { buffer, size, hotspot: Math.floor(size / 2) }
}
