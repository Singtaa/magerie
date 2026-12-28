// Voronoi (Worley) noise: distance to one random point per cell.

function seededRandom(seed: number): () => number {
    return () => {
        seed = (seed * 1664525 + 1013904223) >>> 0
        return (seed >>> 0) / 4294967296
    }
}

function hash2D(x: number, y: number, seed: number): number {
    let h = seed
    h ^= x * 374761393
    h ^= y * 668265263
    h = (h * 1103515245 + 12345) >>> 0
    return h
}

function getCellPoint(cellX: number, cellY: number, seed: number, periodX = 0, periodY = 0): [number, number] {
    // Only the HASH id wraps (tileable output); the point itself stays in
    // the unwrapped cell so distances across the seam are measured to the
    // neighbour's true position. Twin of the kernel's voronoiNoise.
    const h = hash2D(wrapCell(cellX, periodX), wrapCell(cellY, periodY), seed)
    const rand = seededRandom(h)
    return [cellX + rand(), cellY + rand()]
}

/** Wrap a lattice id into [0, period); period 0 = no wrap. */
function wrapCell(c: number, period: number): number {
    if (period <= 0) return c
    const m = c % period
    return m < 0 ? m + period : m
}

/** F1: distance to the closest point, about [0, 1]. */
export function voronoi2D(x: number, y: number, seed: number, periodX = 0, periodY = 0): number {
    const cellX = Math.floor(x)
    const cellY = Math.floor(y)

    let minDist = Infinity

    // A 3x3 neighbourhood holds the nearest point.
    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            const [px, py] = getCellPoint(cellX + dx, cellY + dy, seed, periodX, periodY)
            const distX = px - x
            const distY = py - y
            const dist = Math.sqrt(distX * distX + distY * distY)
            minDist = Math.min(minDist, dist)
        }
    }

    // Typical max F1 is about sqrt(2)/2.
    return Math.min(1, minDist / 0.707)
}

/** F2: distance to the second-closest point; brighter than F1, same cells. */
export function voronoi2DF2(x: number, y: number, seed: number, periodX = 0, periodY = 0): number {
    const cellX = Math.floor(x)
    const cellY = Math.floor(y)

    let minDist1 = Infinity
    let minDist2 = Infinity

    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            const [px, py] = getCellPoint(cellX + dx, cellY + dy, seed, periodX, periodY)
            const distX = px - x
            const distY = py - y
            const dist = Math.sqrt(distX * distX + distY * distY)
            if (dist < minDist1) {
                minDist2 = minDist1
                minDist1 = dist
            } else if (dist < minDist2) {
                minDist2 = dist
            }
        }
    }

    return Math.min(1, minDist2 / 0.707)
}

/** F2 - F1: dark along cell edges. */
export function voronoi2DEdges(x: number, y: number, seed: number, periodX = 0, periodY = 0): number {
    const cellX = Math.floor(x)
    const cellY = Math.floor(y)

    let minDist1 = Infinity
    let minDist2 = Infinity

    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            const [px, py] = getCellPoint(cellX + dx, cellY + dy, seed, periodX, periodY)
            const distX = px - x
            const distY = py - y
            const dist = Math.sqrt(distX * distX + distY * distY)

            if (dist < minDist1) {
                minDist2 = minDist1
                minDist1 = dist
            } else if (dist < minDist2) {
                minDist2 = dist
            }
        }
    }

    return Math.min(1, (minDist2 - minDist1) * 2)
}

/** F1 octave sum, normalised to about [0, 1]. */
export function voronoi2DFbm(
    x: number,
    y: number,
    seed: number,
    octaves: number = 1,
    persistence: number = 0.5
): number {
    let total = 0
    let amplitude = 1
    let frequency = 1
    let maxValue = 0

    for (let i = 0; i < octaves; i++) {
        total += voronoi2D(x * frequency, y * frequency, seed + i * 1000) * amplitude
        maxValue += amplitude
        amplitude *= persistence
        frequency *= 2
    }

    return total / maxValue
}

/**
 * The nearest cell's own random value in [0, 1] (#588): flat facets. Not
 * derivable from the distance modes downstream, hence a mode, not a filter.
 */
export function voronoi2DCell(x: number, y: number, seed: number, periodX = 0, periodY = 0): number {
    const cellX = Math.floor(x)
    const cellY = Math.floor(y)

    let minDist = Infinity
    let nearestX = cellX
    let nearestY = cellY

    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            const [px, py] = getCellPoint(cellX + dx, cellY + dy, seed, periodX, periodY)
            const distX = px - x
            const distY = py - y
            const dist = Math.sqrt(distX * distX + distY * distY)
            if (dist < minDist) {
                minDist = dist
                nearestX = cellX + dx
                nearestY = cellY + dy
            }
        }
    }

    // Offset seed so the facet value is independent of the point placement
    // that produced it - twin of the shader's `seed + 7777`.
    return hash2D(wrapCell(nearestX, periodX), wrapCell(nearestY, periodY), seed + 7777) / 4294967296
}
