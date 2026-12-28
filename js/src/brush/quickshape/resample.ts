import type { StrokePoint } from "./types"

/** Endpoints are kept exactly. Zero arclength gives n copies of the first
 *  point. */
export function resampleByArclength(input: StrokePoint[], n: number): StrokePoint[] {
    if (input.length < 2 || n < 2) return input.map(p => ({ ...p }))

    const cum: number[] = [0]
    let total = 0
    for (let i = 1; i < input.length; i++) {
        const dx = input[i].x - input[i - 1].x
        const dy = input[i].y - input[i - 1].y
        total += Math.sqrt(dx * dx + dy * dy)
        cum.push(total)
    }

    if (total < 1e-9) {
        return Array.from({ length: n }, () => ({ ...input[0] }))
    }

    const step = total / (n - 1)
    const out: StrokePoint[] = [{ ...input[0] }]
    let segIdx = 1

    for (let i = 1; i < n - 1; i++) {
        const target = i * step
        while (segIdx < cum.length - 1 && cum[segIdx] < target) segIdx++
        const a = input[segIdx - 1]
        const b = input[segIdx]
        const segLen = cum[segIdx] - cum[segIdx - 1]
        const u = segLen > 1e-9 ? (target - cum[segIdx - 1]) / segLen : 0
        out.push({
            x: a.x + (b.x - a.x) * u,
            y: a.y + (b.y - a.y) * u,
            pressure: a.pressure + (b.pressure - a.pressure) * u,
            t: a.t + (b.t - a.t) * u,
        })
    }

    out.push({ ...input[input.length - 1] })
    return out
}

/** Small window, so corners survive. */
export function smoothPoints(points: StrokePoint[], windowSize: number = 3): StrokePoint[] {
    if (points.length <= windowSize) return points.map(p => ({ ...p }))
    const half = Math.floor(windowSize / 2)
    const out: StrokePoint[] = []
    for (let i = 0; i < points.length; i++) {
        let sx = 0, sy = 0, sp = 0, st = 0, count = 0
        const lo = Math.max(0, i - half)
        const hi = Math.min(points.length - 1, i + half)
        for (let j = lo; j <= hi; j++) {
            sx += points[j].x
            sy += points[j].y
            sp += points[j].pressure
            st += points[j].t
            count++
        }
        out.push({ x: sx / count, y: sy / count, pressure: sp / count, t: st / count })
    }
    return out
}

export function pathLength(points: StrokePoint[]): number {
    let total = 0
    for (let i = 1; i < points.length; i++) {
        const dx = points[i].x - points[i - 1].x
        const dy = points[i].y - points[i - 1].y
        total += Math.sqrt(dx * dx + dy * dy)
    }
    return total
}

export function bboxDiagonal(points: StrokePoint[]): number {
    if (points.length === 0) return 0
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const p of points) {
        if (p.x < minX) minX = p.x
        if (p.x > maxX) maxX = p.x
        if (p.y < minY) minY = p.y
        if (p.y > maxY) maxY = p.y
    }
    const dx = maxX - minX
    const dy = maxY - minY
    return Math.sqrt(dx * dx + dy * dy)
}
