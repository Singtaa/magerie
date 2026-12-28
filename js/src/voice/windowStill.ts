// A still of another app's window, for a laser stroke drawn over it
// (window.ts): the stroke ringed on it, so the picture shows what the words
// name, and what a loop went round at twice its size, so a small thing (a
// leaf, a blade of grass) is seen without opening the video. The board's own
// pictures come ringed from the renderer (track.ts); a window's is a PNG the
// system wrote, so its ring is drawn here, when the note is written.

/** The ring's colour (#00E5FF): clear of the laser's red and the UI's greys. */
const RING = [0, 229, 255] as const
/** Its half-width, pixels of the still; a point's ring radius. */
const HALF = 2
const DOT = 14
/** The zoom: how much bigger, the margin round the stroke (a share of its
 *  larger side, pixels at least), and the stroke's largest side it is made
 *  for (past it the picture itself shows it well enough). */
const ZOOM = 2
const ZOOM_MARGIN = 0.25
const ZOOM_MARGIN_PX = 12
const ZOOM_MOST = 600
/** Larger than any still the native side writes (AppleVoiceWindow.mm, kStillSide). */
const STILL_MOST = 4096

type Px = { x: number; y: number }

export interface WindowStill {
    /** The still, ringed, as a PNG; null when the file cannot be read. */
    png(): Uint8Array | null
    /** What the ring went round, a margin about it, at twice its size and
     *  ringed; null for a point, or a stroke too large to need it. */
    zoom(): Uint8Array | null
}

/** The still in the file `path`; `ring`: the stroke, 0 to 1 of the window (one
 *  point: a circle round it). Read on the first ask, both pictures at once. */
export function windowStill(path: string, ring: readonly { u: number; v: number }[]): WindowStill {
    let made: { png: Uint8Array | null; zoom: Uint8Array | null } | null = null
    const get = () => (made ??= make(path, ring))
    return { png: () => get().png, zoom: () => get().zoom }
}

function make(path: string, ring: readonly { u: number; v: number }[]): { png: Uint8Array | null; zoom: Uint8Array | null } {
    const read = magerie.imaging?.decodeFileStraightRGBA8(path, STILL_MOST)
    if (!read || "error" in read) return { png: null, zoom: null }
    const { width, height } = read
    const rgba = new Uint8Array(read.data)
    const px = ring.map((p) => ({ x: p.u * width, y: p.v * height }))
    // The zoom first: its ring is drawn on the crop, at the crop's size.
    const zoom = zoomed(rgba, width, height, px)
    drawRing(rgba, width, height, px)
    return { png: encode(rgba, width, height), zoom }
}

function zoomed(rgba: Uint8Array, width: number, height: number, px: Px[]): Uint8Array | null {
    if (px.length < 2) return null
    const xs = px.map((p) => p.x), ys = px.map((p) => p.y)
    const side = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
    const pad = Math.max(ZOOM_MARGIN_PX, side * ZOOM_MARGIN)
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad)), y0 = Math.max(0, Math.floor(Math.min(...ys) - pad))
    const x1 = Math.min(width, Math.ceil(Math.max(...xs) + pad)), y1 = Math.min(height, Math.ceil(Math.max(...ys) + pad))
    const w = x1 - x0, h = y1 - y0
    if (side > ZOOM_MOST || w < 2 || h < 2) return null
    const crop = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) crop.set(rgba.subarray(((y0 + y) * width + x0) * 4, ((y0 + y) * width + x1) * 4), y * w * 4)
    drawRing(crop, w, h, px.map((p) => ({ x: p.x - x0, y: p.y - y0 })))
    const big = magerie.imaging?.zoomNearest(crop, w, h, ZOOM)
    return big ? encode(new Uint8Array(big), w * ZOOM, h * ZOOM) : null
}

function encode(rgba: Uint8Array, width: number, height: number): Uint8Array | null {
    const png = magerie.imaging!.encodeStraightRGBA8(rgba, width, height, "png")
    return "error" in png ? null : new Uint8Array(png.bytes)
}

/** Draws the ring `px` on a width x height RGBA picture. */
function drawRing(rgba: Uint8Array, width: number, height: number, px: Px[]): void {
    const dab = (cx: number, cy: number) => {
        for (let y = Math.floor(cy - HALF); y <= Math.ceil(cy + HALF); y++) {
            for (let x = Math.floor(cx - HALF); x <= Math.ceil(cx + HALF); x++) {
                if (x < 0 || y < 0 || x >= width || y >= height || (x - cx) ** 2 + (y - cy) ** 2 > HALF * HALF + 0.5) continue
                const i = (y * width + x) * 4
                rgba[i] = RING[0]; rgba[i + 1] = RING[1]; rgba[i + 2] = RING[2]; rgba[i + 3] = 255
            }
        }
    }
    const line = (a: Px, b: Px) => {
        const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)))
        for (let s = 0; s <= steps; s++) dab(a.x + (b.x - a.x) * s / steps, a.y + (b.y - a.y) * s / steps)
    }
    if (px.length === 1) {
        const c = px[0]
        const around = Array.from({ length: 41 }, (_, i) => ({ x: c.x + DOT * Math.cos(i * Math.PI / 20), y: c.y + DOT * Math.sin(i * Math.PI / 20) }))
        for (let i = 1; i < around.length; i++) line(around[i - 1], around[i])
        dab(c.x, c.y)
    } else {
        for (let i = 1; i < px.length; i++) line(px[i - 1], px[i])
    }
}
