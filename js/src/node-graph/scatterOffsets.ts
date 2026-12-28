// Phyllotaxis scatter so multi-file drops fan out around the drop point: the
// i'th point at r = spacing * sqrt(i + 0.5), theta = i * golden angle, with a
// small jitter so the spiral doesn't read as a pattern, recentred so the
// centroid is (0, 0).

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

export function computeScatterOffsets(
    count: number,
    spacing: number,
    jitterRatio = 0.10,
    random: () => number = Math.random,
): Array<{ dx: number; dy: number }> {
    if (count <= 0) return []
    const jitter = spacing * jitterRatio
    const points: Array<{ dx: number; dy: number }> = []
    let cx = 0
    let cy = 0
    for (let i = 0; i < count; i++) {
        const r = spacing * Math.sqrt(i + 0.5)
        const t = i * GOLDEN_ANGLE
        const jx = (random() * 2 - 1) * jitter
        const jy = (random() * 2 - 1) * jitter
        const dx = r * Math.cos(t) + jx
        const dy = r * Math.sin(t) + jy
        points.push({ dx, dy })
        cx += dx
        cy += dy
    }
    cx /= count
    cy /= count
    for (const p of points) {
        p.dx -= cx
        p.dy -= cy
    }
    return points
}
