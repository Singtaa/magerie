// The brush mark instrument (#962): reads a painted mark the same way
// whatever painted it (a probe canvas, a Procreate PNG), and compares two
// sets of marks at matched darkness rather than matched pressure, since a
// hand (or another app) cannot be held to a pressure.
//
// A mark is read through its STRAIGHTENED field: each column is shifted so
// its ink centroid sits on the lane's line, which takes a hand's wobble out
// of every measure. On that field:
//  - the core is the middle half of the rows the mark fills at half its
//    peak darkness (at least 3 rows), the part no edge fade reaches;
//  - darkness is the core's mean;
//  - fill is the share of core pixels where ink covers the paper
//    (darkness >= GAP): 1 is no paper showing, as a solid core reads;
//  - grain contrast is how much the core varies (its standard deviation);
//  - grain size is the speckle size: twice the lag, in px, at which the
//    core's autocorrelation falls to one half, so a field of s px speckles
//    reads s (0 where the contrast is under TEXTURE_FLOOR);
//  - edge softness is the width of the fade at the edge, 80% to 20% of the
//    core's darkness, on a profile lined up on each column's own edge (so
//    a wandering edge is not read as a soft one), both sides averaged;
//  - edge roughness is how much the edge wanders at scales below the
//    mark's width: the RMS of each column's half-darkness edge about its
//    moving mean, both sides averaged.

/** Darkness 0 (bare paper) to 1 (solid ink) at each pixel. */
export interface MarkImage {
    width: number
    height: number
    darkness: (x: number, y: number) => number
}

/** RGBA pixels as darkness: alpha when any pixel is see-through (ink on a
 *  clear layer), else 1 - luma (ink on white paper). Straight or
 *  premultiplied alpha read the same, since only alpha is used then. */
export function markImageFromRGBA(data: Uint8Array, width: number, height: number): MarkImage {
    let clear = false
    for (let i = 3; i < data.length && !clear; i += 4) if (data[i] < 255) clear = true
    return {
        width,
        height,
        darkness: clear
            ? (x, y) => data[(y * width + x) * 4 + 3] / 255
            : (x, y) => {
                const i = (y * width + x) * 4
                return 1 - (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255
            },
    }
}

/** A mark runs along the line y = cy; x0..x1 is the part read, and the mark
 *  lies within `band` px of the line. */
export interface MarkRegion {
    x0: number
    x1: number
    cy: number
    band: number
}

export interface MarkReading {
    darkness: number
    fill: number
    /** the core's darkness, standard deviation: how much texture shows */
    grainContrast: number
    /** px */
    grainSize: number
    /** px */
    edgeSoftness: number
    /** px */
    edgeRoughness: number
    /** px, at half the core's darkness */
    width: number
    /** How many pixels the core holds (set by readMark): one of them is the
     *  finest step `fill` can take. */
    corePixels?: number
}

/** Darker than this, ink covers the paper. */
export const GAP = 0.15
/** A core whose darkness varies less than this (standard deviation) shows
 *  no texture, so it has no grain size. */
export const TEXTURE_FLOOR = 0.03
const METRICS = ["darkness", "fill", "grainContrast", "grainSize", "edgeSoftness", "edgeRoughness", "width"] as const
export type MarkMetric = typeof METRICS[number]

/** Rows -band..band (index k + band) by columns x0..x1-1, each column
 *  shifted so its ink centroid lands on row 0. */
function straighten(img: MarkImage, r: MarkRegion): { rows: Float64Array[]; cols: number } {
    const cols = r.x1 - r.x0
    const rows = Array.from({ length: 2 * r.band + 1 }, () => new Float64Array(cols))
    const at = (x: number, y: number) => (x < 0 || y < 0 || x >= img.width || y >= img.height ? 0 : img.darkness(x, y))
    for (let i = 0; i < cols; i++) {
        const x = r.x0 + i
        let mass = 0
        let moment = 0
        for (let y = r.cy - r.band; y <= r.cy + r.band; y++) {
            const d = at(x, y)
            mass += d
            moment += d * y
        }
        const c = mass > 1e-6 ? Math.round(moment / mass) : r.cy
        for (let k = -r.band; k <= r.band; k++) rows[k + r.band][i] = at(x, c + k)
    }
    return { rows, cols }
}

const mean = (v: ArrayLike<number>) => {
    let s = 0
    for (let i = 0; i < v.length; i++) s += v[i]
    return v.length ? s / v.length : 0
}

/** Where `profile` crosses `level` walking from index `from` by `step`,
 *  interpolated; the walk's end when it never does. */
function crossing(profile: number[], from: number, step: 1 | -1, level: number): number {
    for (let k = from; k + step >= 0 && k + step < profile.length; k += step) {
        const a = profile[k]
        const b = profile[k + step]
        if (a >= level && b < level) return k + (step * (a - level)) / (a - b)
    }
    return step > 0 ? profile.length - 1 : 0
}

/** The lag at which the autocorrelation of `series` (each row, mean taken
 *  out) falls to one half; 0 when the series is flat. */
function halfLag(series: Float64Array[], maxLag: number): number {
    let variance = 0
    let n = 0
    const centred = series.map(s => {
        const m = mean(s)
        const c = s.map(v => v - m)
        for (const v of c) variance += v * v
        n += c.length
        return c
    })
    if (n === 0 || variance / n < 1e-6) return 0
    let prev = 1
    for (let lag = 1; lag <= maxLag; lag++) {
        let s = 0
        let count = 0
        for (const c of centred) for (let i = 0; i + lag < c.length; i++) { s += c[i] * c[i + lag]; count++ }
        const r = count ? s / count / (variance / n) : 0
        if (r <= 0.5) return lag - 1 + (prev - 0.5) / (prev - r)
        prev = r
    }
    return maxLag
}

/** Every measure of one mark. */
export function readMark(img: MarkImage, r: MarkRegion): MarkReading {
    const { rows, cols } = straighten(img, r)
    const profile = rows.map(row => mean(row))
    let peakK = 0
    for (let k = 1; k < profile.length; k++) if (profile[k] > profile[peakK]) peakK = k
    const peak = profile[peakK]
    const none = { darkness: 0, fill: 0, grainContrast: 0, grainSize: 0, edgeSoftness: 0, edgeRoughness: 0, width: 0 }
    if (peak < 1e-3) return none
    const top = crossing(profile, peakK, -1, peak / 2)
    const bottom = crossing(profile, peakK, 1, peak / 2)
    const width = bottom - top
    const mid = (top + bottom) / 2
    const half = Math.max(1, Math.round(width / 4))
    const k0 = Math.max(0, Math.round(mid) - half)
    const k1 = Math.min(profile.length - 1, Math.round(mid) + half)
    const core = rows.slice(k0, k1 + 1)
    let sum = 0
    let covered = 0
    for (const row of core) for (const v of row) { sum += v; if (v >= GAP) covered++ }
    const coreN = core.length * cols
    const darkness = sum / coreN
    const fill = covered / coreN
    let sq = 0
    for (const row of core) for (const v of row) sq += (v - darkness) * (v - darkness)
    const grainContrast = Math.sqrt(sq / coreN)
    // Texture along the stroke (each core row) and across it (each column
    // of the core), summed (each is half the speckle); across falls back to
    // along when the core is too thin. No texture to see, no grain size.
    let grainSize = 0
    if (grainContrast >= TEXTURE_FLOOR) {
        const along = halfLag(core, Math.min(64, Math.floor(cols / 4)))
        const columns = Array.from({ length: cols }, (_v, i) => Float64Array.from(core.map(row => row[i])))
        const across = core.length >= 6 ? halfLag(columns, Math.floor(core.length / 2)) : along
        grainSize = along + across
    }
    // Each column's edge, walking in from the band's rim: where the column
    // (3-column smoothed) first reaches half the core's darkness, to a
    // fraction of a row. A column already half dark at the rim has no edge
    // inside the band, and is left out (NaN).
    const level = mean(profile.slice(k0, k1 + 1))
    const smooth = (k: number, i: number) => (rows[k][Math.max(0, i - 1)] + rows[k][i] + rows[k][Math.min(cols - 1, i + 1)]) / 3
    const edges = (fromTop: boolean) => {
        const e: number[] = []
        const step = fromTop ? 1 : -1
        for (let i = 0; i < cols; i++) {
            let found = NaN
            for (let s = 1; s < rows.length; s++) {
                const k = fromTop ? s : rows.length - 1 - s
                const v = smooth(k, i)
                if (v >= level / 2) {
                    const before = smooth(k - step, i)
                    if (before < level / 2) found = k - step * ((v - level / 2) / (v - before))
                    break
                }
            }
            e.push(found)
        }
        return e
    }
    const window = Math.max(3, Math.round(width))
    const topEdge = edges(true)
    const bottomEdge = edges(false)
    const edgeRoughness = (wander(topEdge, window) + wander(bottomEdge, window)) / 2
    // The fade from 80% to 20% of the core's darkness, on a profile that
    // lines every column up on its own edge first, so a wandering edge
    // reads as roughness and only a gradual one as softness.
    const reach = Math.max(8, Math.round(width / 2))
    const aligned = (e: number[], outward: 1 | -1) => {
        const profileOut: number[] = []
        for (let o = -reach; o <= reach; o++) {
            let s = 0
            let n = 0
            for (let i = 0; i < cols; i++) {
                if (!Number.isFinite(e[i])) continue
                const pos = e[i] + outward * o
                const k = Math.floor(pos)
                if (k < 0 || k + 1 >= rows.length) continue
                const f = pos - k
                s += smooth(k, i) * (1 - f) + smooth(k + 1, i) * f
                n++
            }
            profileOut.push(n ? s / n : 0)
        }
        // Index 0 is deepest inside, the end furthest out.
        return Math.abs(crossing(profileOut, 0, 1, 0.2 * level) - crossing(profileOut, 0, 1, 0.8 * level))
    }
    const edgeSoftness = (aligned(topEdge, -1) + aligned(bottomEdge, 1)) / 2
    return { darkness, fill, grainContrast, grainSize, edgeSoftness, edgeRoughness, width, corePixels: coreN }
}

/** RMS of `e` about its moving mean over +-window (NaN columns skipped). */
function wander(e: number[], window: number): number {
    let s = 0
    let n = 0
    for (let i = 0; i < e.length; i++) {
        if (!Number.isFinite(e[i])) continue
        let a = 0
        let k = 0
        for (let j = Math.max(0, i - window); j <= Math.min(e.length - 1, i + window); j++) if (Number.isFinite(e[j])) { a += e[j]; k++ }
        const d = e[i] - a / k
        s += d * d
        n++
    }
    return n ? Math.sqrt(s / n) : 0
}

export interface LabelledReading {
    label: string
    reading: MarkReading
}

export interface DarknessMatch {
    /** The candidates' readings interpolated to the target's darkness. */
    matched: MarkReading
    /** The two candidates it lies between (the same one twice at an end). */
    between: [string, string]
    /** 0 at between[0], 1 at between[1]. */
    t: number
    /** The target is darker or lighter than every candidate. */
    outOfRange: boolean
}

/** The finest darkness difference a mark read back from an 8-bit PNG can
 *  show: one channel step. Two darknesses closer than this are the same mark
 *  as far as the instrument can tell. */
export const DARKNESS_STEP = 1 / 255

/** The point on a ladder of candidate marks (any order) whose darkness
 *  equals `darkness`, every other measure interpolated linearly in
 *  darkness. A darkness within DARKNESS_STEP of a rung is that rung: the
 *  instrument can't place it between two rungs any finer than the PNG it
 *  was read from. */
export function matchDarkness(darkness: number, candidates: LabelledReading[]): DarknessMatch {
    if (candidates.length === 0) throw new Error("matchDarkness: no candidates")
    const sorted = [...candidates].sort((a, b) => a.reading.darkness - b.reading.darkness)
    const nearest = sorted.reduce((best, c) => (Math.abs(c.reading.darkness - darkness) < Math.abs(best.reading.darkness - darkness) ? c : best))
    if (Math.abs(nearest.reading.darkness - darkness) <= DARKNESS_STEP) {
        return { matched: nearest.reading, between: [nearest.label, nearest.label], t: 0, outOfRange: false }
    }
    const lo = sorted[0]
    const hi = sorted[sorted.length - 1]
    if (darkness <= lo.reading.darkness) return { matched: lo.reading, between: [lo.label, lo.label], t: 0, outOfRange: darkness < lo.reading.darkness - 1e-9 }
    if (darkness >= hi.reading.darkness) return { matched: hi.reading, between: [hi.label, hi.label], t: 0, outOfRange: darkness > hi.reading.darkness + 1e-9 }
    let i = 0
    while (sorted[i + 1].reading.darkness < darkness) i++
    const a = sorted[i]
    const b = sorted[i + 1]
    const span = b.reading.darkness - a.reading.darkness
    const t = span > 1e-12 ? (darkness - a.reading.darkness) / span : 0
    const matched = Object.fromEntries(METRICS.map(m => [m, a.reading[m] + (b.reading[m] - a.reading[m]) * t])) as unknown as MarkReading
    return { matched, between: [a.label, b.label], t, outOfRange: false }
}

/** How far apart two marks may read before the instrument calls them
 *  different. Grain size compares in px; softness and roughness as a share
 *  of each mark's own width, since the two may be drawn at different sizes,
 *  and as a ratio (one half again the other), with a floor so two near-zero
 *  readings never differ. */
export const TOLERANCE = {
    fill: 0.1,
    /** standard deviation of the core's darkness */
    grainContrast: 0.05,
    /** ratio, either way */
    grainSize: 1.5,
    /** ratio of the shares of width, either way */
    edgeRatio: 1.5,
    /** share of width under which softness never differs */
    edgeSoftnessFloor: 0.02,
    /** share of width under which roughness never differs */
    edgeRoughnessFloor: 0.01,
}
export type GapFlag = "fill" | "grainContrast" | "grainSize" | "edgeSoftness" | "edgeRoughness"

export interface MarkGap {
    fill: number
    grainContrast: number
    /** reference / other; 1 when both are flat */
    grainRatio: number
    /** share of width, reference minus other */
    edgeSoftness: number
    edgeRoughness: number
    /** the measures outside TOLERANCE */
    flags: GapFlag[]
}

/** `other` measured against `reference`, both at the same darkness. */
export function markGap(reference: MarkReading, other: MarkReading): MarkGap {
    const share = (v: number, w: number) => (w > 0 ? v / w : 0)
    const fill = reference.fill - other.fill
    const grainContrast = reference.grainContrast - other.grainContrast
    const a = reference.grainSize
    const b = other.grainSize
    const grainRatio = a < 0.5 && b < 0.5 ? 1 : a / Math.max(b, 1e-6)
    const softA = share(reference.edgeSoftness, reference.width)
    const softB = share(other.edgeSoftness, other.width)
    const roughA = share(reference.edgeRoughness, reference.width)
    const roughB = share(other.edgeRoughness, other.width)
    const edgeSoftness = softA - softB
    const edgeRoughness = roughA - roughB
    const apart = (a: number, b: number, floor: number) => Math.max(a, b) > floor && Math.max(a, b) > TOLERANCE.edgeRatio * Math.max(Math.min(a, b), floor)
    const flags: MarkGap["flags"] = []
    if (Math.abs(fill) > TOLERANCE.fill) flags.push("fill")
    if (Math.abs(grainContrast) > TOLERANCE.grainContrast) flags.push("grainContrast")
    if (grainRatio > TOLERANCE.grainSize || grainRatio < 1 / TOLERANCE.grainSize) flags.push("grainSize")
    if (apart(softA, softB, TOLERANCE.edgeSoftnessFloor)) flags.push("edgeSoftness")
    if (apart(roughA, roughB, TOLERANCE.edgeRoughnessFloor)) flags.push("edgeRoughness")
    return { fill, grainContrast, grainRatio, edgeSoftness, edgeRoughness, flags }
}

// An X, and a stroke's ends
/** An X: two marks crossing at (cx, cy), one `angle` degrees below
 *  horizontal and one above, each `half` px from the centre to its ends. */
export interface CrossRegion {
    cx: number
    cy: number
    angle: number
    half: number
    band: number
    /** Read each arm only left of the centre, where it starts when drawn
     *  left to right: a finger stroke's tail may go undrawn. */
    leftOnly?: boolean
}

export interface CrossReading {
    /** mean darkness within a quarter of the arms' width of the centre */
    crossing: number
    /** the arms' core darkness, both arms, both sides of the centre */
    arm: number
    /** two layers of the arms' darkness, one over the other: 1 - (1 - arm)^2 */
    layered: number
    width: number
}

/** `img` turned about (cx, cy) so that its row cy runs along the direction
 *  (cos deg, sin deg), y down. Nearest pixel. */
function turned(img: MarkImage, cx: number, cy: number, deg: number): MarkImage {
    const c = Math.cos((deg * Math.PI) / 180)
    const s = Math.sin((deg * Math.PI) / 180)
    return {
        width: img.width,
        height: img.height,
        darkness: (x, y) => {
            const sx = Math.round(cx + (x - cx) * c - (y - cy) * s)
            const sy = Math.round(cy + (x - cx) * s + (y - cy) * c)
            return sx < 0 || sy < 0 || sx >= img.width || sy >= img.height ? 0 : img.darkness(sx, sy)
        },
    }
}

/** The crossing against the arms. Each arm is read from 45% to 85% of the
 *  way out: clear of the other arm's ink while 0.45 * half * sin(2 * angle)
 *  exceeds the band plus half the arms' width, and of a stroke's fade-in at
 *  its start. */
export function readCross(img: MarkImage, r: CrossRegion): CrossReading {
    const a = Math.round(0.45 * r.half)
    const b = Math.round(0.85 * r.half)
    const arms = [r.angle, -r.angle].flatMap(deg => {
        const t = turned(img, r.cx, r.cy, deg)
        const left = readMark(t, { x0: r.cx - b, x1: r.cx - a, cy: r.cy, band: r.band })
        return r.leftOnly ? [left] : [left, readMark(t, { x0: r.cx + a, x1: r.cx + b, cy: r.cy, band: r.band })]
    })
    const arm = mean(arms.map(m => m.darkness))
    const width = mean(arms.map(m => m.width))
    const rad = Math.max(1, width / 4)
    let sum = 0
    let n = 0
    for (let y = Math.floor(r.cy - rad); y <= Math.ceil(r.cy + rad); y++) {
        for (let x = Math.floor(r.cx - rad); x <= Math.ceil(r.cx + rad); x++) {
            if ((x - r.cx) ** 2 + (y - r.cy) ** 2 > rad * rad || x < 0 || y < 0 || x >= img.width || y >= img.height) continue
            sum += img.darkness(x, y)
            n++
        }
    }
    return { crossing: n ? sum / n : 0, arm, layered: 1 - (1 - arm) ** 2, width }
}

/** How an X's darker overlap meets its arms: "stacked tape" (#962),
 *  where a crossing reads as two flat films whose outlines both show. */
export interface CrossBoundaryReading {
    /** the overlap's step above the arms: crossing - arm */
    step: number
    /** px across the step, 80% to 20% of it, measured square to the other
     *  arm (along an arm's centreline, times the sine of the angle between
     *  the arms), both arms' left sides averaged; NaN with no step to read */
    boundary: number
    /** px, a lone arm's own edge fade (readMark's edge softness): what the
     *  boundary would be if the overlap only stacked the two arms' edges */
    armEdge: number
    width: number
}

export function readCrossBoundary(img: MarkImage, r: CrossRegion): CrossBoundaryReading {
    const cross = readCross(img, r)
    const a = Math.round(0.45 * r.half)
    const b = Math.round(0.85 * r.half)
    const across = Math.sin((2 * r.angle * Math.PI) / 180)
    const rows = Math.max(1, Math.round(cross.width / 6))
    const step = cross.crossing - cross.arm
    const sides: number[] = []
    const edges: number[] = []
    for (const deg of [r.angle, -r.angle]) {
        const t = turned(img, r.cx, r.cy, deg)
        edges.push(readMark(t, { x0: r.cx - b, x1: r.cx - a, cy: r.cy, band: r.band }).edgeSoftness)
        if (!(step > 0.02)) continue
        // Along the centreline from the centre outwards, a few rows averaged.
        const f: number[] = []
        for (let s = 0; s <= b; s++) {
            let sum = 0
            for (let y = -rows; y <= rows; y++) sum += t.darkness(r.cx - s, r.cy + y)
            f.push(sum / (2 * rows + 1))
        }
        const at = (frac: number): number => {
            const level = cross.arm + frac * step
            for (let s = 1; s < f.length; s++) {
                if (f[s] <= level && f[s - 1] > level) return s - 1 + (f[s - 1] - level) / (f[s - 1] - f[s])
            }
            return NaN
        }
        const w = (at(0.2) - at(0.8)) * across
        if (Number.isFinite(w)) sides.push(w)
    }
    return { step, boundary: sides.length ? mean(sides) : NaN, armEdge: mean(edges), width: cross.width }
}

export interface TipReading {
    /** px of the body's ink missing at the start (the x0 end), from where
     *  the ink begins */
    start: number
    /** the same at the end (the x1 end) */
    end: number
    /** the body's width, px */
    width: number
}

/** A stroke's two ends: it runs along y = cy from about x0 to about x1, and
 *  ink is looked for up to `band` px past each. A column's ink is its
 *  darkness summed, so a thinning tip and a fading one both read as less
 *  ink, smoothed over an eighth of the width; the body is the median of the
 *  middle third. Each end is the body's ink missing, summed column by
 *  column over two widths from where a quarter column of ink has gathered
 *  (short of the middle third). Sums, not the first column past a level:
 *  grain near any one level would move that a long way. Two widths, not
 *  more: grain that clumps at a dab's size drifts the body's ink 5-10%
 *  over a stretch, and a longer sum gathers it. A square end reads about
 *  0.06 widths, a round cap 0.1 and a taper of length L up to two widths
 *  about 0.41 L; a longer taper reads short of that. */
export function readTips(img: MarkImage, r: MarkRegion): TipReading {
    const third = Math.round((r.x1 - r.x0) / 3)
    const body = readMark(img, { ...r, x0: r.x0 + third, x1: r.x1 - third })
    const lo = Math.max(0, r.x0 - r.band)
    const hi = Math.min(img.width, r.x1 + r.band)
    const ink: number[] = []
    for (let x = lo; x < hi; x++) {
        let s = 0
        for (let y = Math.max(0, r.cy - r.band); y <= Math.min(img.height - 1, r.cy + r.band); y++) s += img.darkness(x, y)
        ink.push(s)
    }
    const h = Math.max(1, Math.round(body.width / 8))
    const smooth = ink.map((_v, i) => mean(ink.slice(Math.max(0, i - h), Math.min(ink.length, i + h + 1))))
    const mid = smooth.slice(r.x0 + third - lo, r.x1 - third - lo).sort((p, q) => p - q)
    const full = mid[Math.floor(mid.length / 2)] ?? 0
    const reach = Math.round(2 * body.width)
    const tip = (from: number, step: 1 | -1, stop: number) => {
        let gathered = 0
        let i = from
        for (; i !== stop && gathered < 0.25 * full; i += step) gathered += smooth[i]
        if (i === stop) return NaN
        let missing = 0
        for (let k = 0; k < reach && i !== stop; k++, i += step) missing += 1 - smooth[i] / full
        return missing
    }
    if (!(full > 0)) return { start: NaN, end: NaN, width: body.width }
    return { start: tip(0, 1, r.x0 + third - lo), end: tip(smooth.length - 1, -1, r.x1 - third - lo - 1), width: body.width }
}
