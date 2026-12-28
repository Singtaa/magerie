import type { BrushSettings } from ".."
import type { RecognizedShape, Vec2 } from "./types"

/** Curves are traced at ~0.5 brush diameters per segment, so replayShape's
 *  spacing walk doesn't skip dabs in tight curvature. Straight-edged shapes
 *  return their vertices. */
export function shapeToPath(shape: RecognizedShape, brushSize: number): Vec2[] {
    const stepRef = Math.max(1, brushSize * 0.5)
    switch (shape.type) {
        case "line":
            return [shape.from, shape.to]

        case "circle": {
            const perim = 2 * Math.PI * shape.r
            const segments = Math.max(64, Math.ceil(perim / stepRef))
            const out: Vec2[] = new Array(segments + 1)
            for (let i = 0; i <= segments; i++) {
                const a = (i / segments) * 2 * Math.PI
                out[i] = { x: shape.cx + shape.r * Math.cos(a), y: shape.cy + shape.r * Math.sin(a) }
            }
            return out
        }

        case "ellipse": {
            const perim = 2 * Math.PI * Math.sqrt(0.5 * (shape.rx * shape.rx + shape.ry * shape.ry))
            const segments = Math.max(64, Math.ceil(perim / stepRef))
            const cosT = Math.cos(shape.theta), sinT = Math.sin(shape.theta)
            const out: Vec2[] = new Array(segments + 1)
            for (let i = 0; i <= segments; i++) {
                const a = (i / segments) * 2 * Math.PI
                const lx = shape.rx * Math.cos(a)
                const ly = shape.ry * Math.sin(a)
                out[i] = { x: shape.cx + cosT * lx - sinT * ly, y: shape.cy + sinT * lx + cosT * ly }
            }
            return out
        }

        case "arc": {
            const sweep = shape.endAngle - shape.startAngle
            const arcLen = Math.abs(sweep) * shape.r
            const segments = Math.max(32, Math.ceil(arcLen / stepRef))
            const out: Vec2[] = new Array(segments + 1)
            for (let i = 0; i <= segments; i++) {
                const a = shape.startAngle + (i / segments) * sweep
                out[i] = { x: shape.cx + shape.r * Math.cos(a), y: shape.cy + shape.r * Math.sin(a) }
            }
            return out
        }

        case "rect": {
            const cosT = Math.cos(shape.theta), sinT = Math.sin(shape.theta)
            const hw = shape.w / 2, hh = shape.h / 2
            const local = [
                { x: -hw, y: -hh }, { x: hw, y: -hh },
                { x: hw, y: hh }, { x: -hw, y: hh },
                { x: -hw, y: -hh },
            ]
            return local.map(c => ({
                x: shape.cx + cosT * c.x - sinT * c.y,
                y: shape.cy + sinT * c.x + cosT * c.y,
            }))
        }

        case "quad":
            return [shape.corners[0], shape.corners[1], shape.corners[2], shape.corners[3], shape.corners[0]]

        case "triangle":
            return [shape.corners[0], shape.corners[1], shape.corners[2], shape.corners[0]]

        case "polygon":
            return shape.vertices.length >= 2
                ? [...shape.vertices, shape.vertices[0]]
                : []

        case "polyline":
            return shape.vertices.slice()
    }
}

export function pathArclength(path: Vec2[]): number {
    let total = 0
    for (let i = 1; i < path.length; i++) {
        const dx = path[i].x - path[i - 1].x
        const dy = path[i].y - path[i - 1].y
        total += Math.sqrt(dx * dx + dy * dy)
    }
    return total
}

export function isClosedShape(shape: RecognizedShape): boolean {
    switch (shape.type) {
        case "line":
        case "arc":
        case "polyline":
            return false
        case "circle":
        case "ellipse":
        case "rect":
        case "quad":
        case "triangle":
        case "polygon":
            return true
    }
}

/** World units; StrokeCoordinator's formula. */
export function spacingFor(settings: BrushSettings, size?: number): number {
    const s = size ?? settings.size
    return Math.max(1, s * 2 * settings.spacing)
}
