import type { PortSide } from "./types"

export function bezierIntersectsRect(
    fromX: number, fromY: number,
    toX: number, toY: number,
    rectMinX: number, rectMinY: number,
    rectMaxX: number, rectMaxY: number,
    fromSide?: PortSide, toSide?: PortSide
): boolean {
    const samples = 20

    const offset = Math.min(90, Math.hypot(toX - fromX, toY - fromY) * 0.5)
    let cp1x: number, cp1y: number, cp2x: number, cp2y: number
    if (fromSide && toSide) {
        const dirOffset = (side: PortSide): [number, number] => {
            switch (side) {
                case "right": return [offset, 0]
                case "left": return [-offset, 0]
            }
        }
        const [d1x, d1y] = dirOffset(fromSide)
        const [d2x, d2y] = dirOffset(toSide)
        cp1x = fromX + d1x; cp1y = fromY + d1y
        cp2x = toX + d2x; cp2y = toY + d2y
    } else {
        const curvature = 0.5
        const dx = toX - fromX
        cp1x = fromX + dx * curvature; cp1y = fromY
        cp2x = toX - dx * curvature; cp2y = toY
    }

    for (let i = 0; i <= samples; i++) {
        const t = i / samples
        const oneMinusT = 1 - t
        const oneMinusT2 = oneMinusT * oneMinusT
        const oneMinusT3 = oneMinusT2 * oneMinusT
        const t2 = t * t
        const t3 = t2 * t

        const x = oneMinusT3 * fromX + 3 * oneMinusT2 * t * cp1x + 3 * oneMinusT * t2 * cp2x + t3 * toX
        const y = oneMinusT3 * fromY + 3 * oneMinusT2 * t * cp1y + 3 * oneMinusT * t2 * cp2y + t3 * toY

        if (x >= rectMinX && x <= rectMaxX && y >= rectMinY && y <= rectMaxY) {
            return true
        }
    }
    return false
}
