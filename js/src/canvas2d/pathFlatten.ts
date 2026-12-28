// Recorded path commands to subpath polylines for fill() / stroke() / clip().
//
// Unlike the spec, which transforms coordinates as each command is
// recorded, the transform current at fill / clip time applies to the whole
// path. That diverges only when a snippet changes the transform between
// path commands, which is rare, and recording-time transforms would mean a
// wider refactor.

import { transformPoint } from "./transform"

const COLLAPSE_RECT_COMMAND_TYPES = new Set(["rect", "moveTo", "lineTo", "closePath"])

/** One `rect()`, or a `moveTo` + 4 `lineTo`s tracing an axis-aligned one;
 *  else null. The only shape isPointInPath / isPointInStroke recognise:
 *  anything richer hit-tests false. Shared by context.ts and recorder.ts so
 *  both answer alike (#401). User space, untransformed, per the hit-test
 *  spec. */
export function collapsePathToSingleRect(commands: ReadonlyArray<PathCommandUnion>): CollapsedRect | null {
    const filtered = commands.filter(c => COLLAPSE_RECT_COMMAND_TYPES.has(c.type))
    const rects = filtered.filter(c => c.type === "rect") as Array<Extract<PathCommandUnion, { type: "rect" }>>
    if (rects.length === 1 && filtered.length === 1) {
        return { x: rects[0].x, y: rects[0].y, w: rects[0].w, h: rects[0].h }
    }

    if (commands.length >= 5) {
        const [m, l1, l2, l3, l4] = commands
        if (
            m.type === "moveTo" && l1.type === "lineTo" && l2.type === "lineTo" &&
            l3.type === "lineTo" && l4.type === "lineTo"
        ) {
            const x = m.x, y = m.y
            const axisAligned = (
                l1.x !== x && l1.y === y &&        // horizontal step
                l2.x === l1.x && l2.y !== y &&     // vertical step
                l3.x === x && l3.y === l2.y &&     // back to left
                l4.x === x && l4.y === y           // back to start
            )
            if (axisAligned) {
                const minX = Math.min(x, l1.x), maxX = Math.max(x, l1.x)
                const minY = Math.min(y, l2.y), maxY = Math.max(y, l2.y)
                return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
            }
        }
    }

    return null
}

const DEFAULT_CURVE_SEGMENTS = 32

/** Destination space. Empty and single-vertex subpaths are dropped. */
export function flattenPath(
    commands: PathCommandUnion[],
    transform: Affine,
    options?: FlattenOptions,
): Subpath[] {
    const segs = options?.curveSegments ?? DEFAULT_CURVE_SEGMENTS
    const subpaths: Subpath[] = []
    let current: Vertex[] = []
    let subpathStart: Vertex | undefined
    let cursor: Vertex = { x: 0, y: 0 }
    let cursorSet = false

    const closeCurrent = (closed: boolean) => {
        if (current.length >= 2) {
            subpaths.push({ vertices: current, closed })
        }
        current = []
        subpathStart = undefined
    }

    const moveTo = (x: number, y: number) => {
        closeCurrent(false)
        const p = transformPoint(transform, x, y)
        current = [p]
        subpathStart = p
        cursor = { x, y }
        cursorSet = true
    }

    /** Per Canvas2D, a curve or lineTo with no preceding moveTo IS that
     *  moveTo. Seeding (0, 0) instead draws a long triangle from the
     *  corner. */
    const startSubpathAt = (x: number, y: number) => {
        const p = transformPoint(transform, x, y)
        current.push(p)
        subpathStart = p
        cursor = { x, y }
        cursorSet = true
    }

    const append = (x: number, y: number) => {
        if (current.length === 0) {
            startSubpathAt(x, y)
            return
        }
        current.push(transformPoint(transform, x, y))
        cursor = { x, y }
        cursorSet = true
    }

    /** Bridges arc / ellipse to the curve's start without moving the
     *  cursor. */
    const connectTo = (x: number, y: number) => {
        if (current.length === 0) {
            startSubpathAt(x, y)
            return
        }
        // A duplicate vertex confuses some rasterisers.
        if (cursor.x === x && cursor.y === y) return
        current.push(transformPoint(transform, x, y))
    }

    for (const cmd of commands) {
        switch (cmd.type) {
            case "moveTo":
                moveTo(cmd.x, cmd.y)
                break
            case "lineTo":
                append(cmd.x, cmd.y)
                break
            case "closePath":
                if (current.length >= 2 && subpathStart) {
                    // End exactly on the start, unless the user already did.
                    const last = current[current.length - 1]
                    if (last.x !== subpathStart.x || last.y !== subpathStart.y) {
                        current.push({ ...subpathStart })
                    }
                }
                closeCurrent(true)
                break
            case "rect": {
                closeCurrent(false)
                const a = transformPoint(transform, cmd.x, cmd.y)
                const b = transformPoint(transform, cmd.x + cmd.w, cmd.y)
                const c = transformPoint(transform, cmd.x + cmd.w, cmd.y + cmd.h)
                const d = transformPoint(transform, cmd.x, cmd.y + cmd.h)
                subpaths.push({ vertices: [a, b, c, d, a], closed: true })
                cursor = { x: cmd.x, y: cmd.y }
                cursorSet = true
                break
            }
            case "quadTo": {
                if (current.length === 0) {
                    // No start point: like browsers, the curve becomes a
                    // moveTo to its endpoint.
                    startSubpathAt(cmd.x, cmd.y)
                    break
                }
                const start = cursor
                for (let i = 1; i <= segs; i++) {
                    const t = i / segs
                    const u = 1 - t
                    const x = u * u * start.x + 2 * u * t * cmd.cx + t * t * cmd.x
                    const y = u * u * start.y + 2 * u * t * cmd.cy + t * t * cmd.y
                    current.push(transformPoint(transform, x, y))
                }
                cursor = { x: cmd.x, y: cmd.y }
                cursorSet = true
                break
            }
            case "cubicTo": {
                if (current.length === 0) {
                    startSubpathAt(cmd.x, cmd.y)
                    break
                }
                const start = cursor
                for (let i = 1; i <= segs; i++) {
                    const t = i / segs
                    const u = 1 - t
                    const x = u * u * u * start.x + 3 * u * u * t * cmd.c1x + 3 * u * t * t * cmd.c2x + t * t * t * cmd.x
                    const y = u * u * u * start.y + 3 * u * u * t * cmd.c1y + 3 * u * t * t * cmd.c2y + t * t * t * cmd.y
                    current.push(transformPoint(transform, x, y))
                }
                cursor = { x: cmd.x, y: cmd.y }
                cursorSet = true
                break
            }
            case "arc": {
                // Clockwise (Y down) unless `ccw`.
                const a0 = cmd.a0
                let sweep = cmd.a1 - a0
                if (cmd.ccw) {
                    if (sweep > 0) sweep -= Math.PI * 2
                } else {
                    if (sweep < 0) sweep += Math.PI * 2
                }
                // Per spec, a straight line to the arc's start.
                const arcStartX = cmd.cx + cmd.r * Math.cos(a0)
                const arcStartY = cmd.cy + cmd.r * Math.sin(a0)
                connectTo(arcStartX, arcStartY)
                // Scaled by sweep, so a small arc is not over-tessellated.
                const arcSegs = Math.max(2, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * segs))
                for (let i = 1; i <= arcSegs; i++) {
                    const t = i / arcSegs
                    const a = a0 + sweep * t
                    const x = cmd.cx + cmd.r * Math.cos(a)
                    const y = cmd.cy + cmd.r * Math.sin(a)
                    current.push(transformPoint(transform, x, y))
                }
                const endX = cmd.cx + cmd.r * Math.cos(cmd.a1)
                const endY = cmd.cy + cmd.r * Math.sin(cmd.a1)
                cursor = { x: endX, y: endY }
                cursorSet = true
                break
            }
            case "ellipse": {
                const cosRot = Math.cos(cmd.rot)
                const sinRot = Math.sin(cmd.rot)
                const a0 = cmd.a0
                let sweep = cmd.a1 - a0
                if (cmd.ccw) {
                    if (sweep > 0) sweep -= Math.PI * 2
                } else {
                    if (sweep < 0) sweep += Math.PI * 2
                }
                const startLocalX = cmd.rx * Math.cos(a0)
                const startLocalY = cmd.ry * Math.sin(a0)
                const startX = cmd.cx + startLocalX * cosRot - startLocalY * sinRot
                const startY = cmd.cy + startLocalX * sinRot + startLocalY * cosRot
                connectTo(startX, startY)
                const arcSegs = Math.max(2, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * segs))
                for (let i = 1; i <= arcSegs; i++) {
                    const t = i / arcSegs
                    const a = a0 + sweep * t
                    const localX = cmd.rx * Math.cos(a)
                    const localY = cmd.ry * Math.sin(a)
                    const x = cmd.cx + localX * cosRot - localY * sinRot
                    const y = cmd.cy + localX * sinRot + localY * cosRot
                    current.push(transformPoint(transform, x, y))
                }
                cursor = { x: cmd.cx, y: cmd.cy }
                cursorSet = true
                break
            }
            case "arcTo": {
                if (current.length === 0) {
                    // Per spec, moveTo(x1, y1).
                    startSubpathAt(cmd.x1, cmd.y1)
                    break
                }
                const result = canvasArcTo(cursor.x, cursor.y, cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.r)
                current.push(transformPoint(transform, result.lineTo.x, result.lineTo.y))
                cursor = { x: result.lineTo.x, y: result.lineTo.y }
                cursorSet = true
                if (result.arc) {
                    const a0 = result.arc.startAngle
                    const a1 = result.arc.endAngle
                    let sweep = a1 - a0
                    if (result.arc.counterclockwise) {
                        if (sweep > 0) sweep -= Math.PI * 2
                    } else {
                        if (sweep < 0) sweep += Math.PI * 2
                    }
                    const arcSegs = Math.max(2, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * segs))
                    for (let i = 1; i <= arcSegs; i++) {
                        const t = i / arcSegs
                        const a = a0 + sweep * t
                        const x = result.arc.cx + result.arc.radius * Math.cos(a)
                        const y = result.arc.cy + result.arc.radius * Math.sin(a)
                        current.push(transformPoint(transform, x, y))
                    }
                    const endX = result.arc.cx + result.arc.radius * Math.cos(a1)
                    const endY = result.arc.cy + result.arc.radius * Math.sin(a1)
                    cursor = { x: endX, y: endY }
                    cursorSet = true
                }
                break
            }
        }
    }

    closeCurrent(false)
    return subpaths
}

// Down here deliberately, after its one use.
import { canvasArcTo } from "./arcTo"
import type { CollapsedRect, FlattenOptions, PathCommandUnion, Subpath, Vertex, Affine } from "./types"
