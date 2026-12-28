// PathBuilder - A fluent API for building SVG path strings
// Usage: new PathBuilder().moveTo(0, 0).lineTo(100, 100).toString()

export class PathBuilder {
    private commands: string[] = []

    /**
     * Move to a point (starts a new subpath)
     */
    moveTo(x: number, y: number): this {
        this.commands.push(`M ${x} ${y}`)
        return this
    }

    /**
     * Draw a line to a point
     */
    lineTo(x: number, y: number): this {
        this.commands.push(`L ${x} ${y}`)
        return this
    }

    /**
     * Draw a horizontal line
     */
    horizontalTo(x: number): this {
        this.commands.push(`H ${x}`)
        return this
    }

    /**
     * Draw a vertical line
     */
    verticalTo(y: number): this {
        this.commands.push(`V ${y}`)
        return this
    }

    /**
     * Draw a quadratic bezier curve
     * @param cpx Control point X
     * @param cpy Control point Y
     * @param x End point X
     * @param y End point Y
     */
    quadTo(cpx: number, cpy: number, x: number, y: number): this {
        this.commands.push(`Q ${cpx} ${cpy} ${x} ${y}`)
        return this
    }

    /**
     * Draw a smooth quadratic bezier curve (control point is reflection of previous)
     */
    smoothQuadTo(x: number, y: number): this {
        this.commands.push(`T ${x} ${y}`)
        return this
    }

    /**
     * Draw a cubic bezier curve
     * @param cp1x First control point X
     * @param cp1y First control point Y
     * @param cp2x Second control point X
     * @param cp2y Second control point Y
     * @param x End point X
     * @param y End point Y
     */
    cubicTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): this {
        this.commands.push(`C ${cp1x} ${cp1y} ${cp2x} ${cp2y} ${x} ${y}`)
        return this
    }

    /**
     * Draw a smooth cubic bezier curve (first control point is reflection of previous)
     */
    smoothCubicTo(cp2x: number, cp2y: number, x: number, y: number): this {
        this.commands.push(`S ${cp2x} ${cp2y} ${x} ${y}`)
        return this
    }

    /**
     * Draw an arc
     * @param rx X radius
     * @param ry Y radius
     * @param rotation X-axis rotation in degrees
     * @param largeArc Use the large arc (> 180 degrees)
     * @param sweep Draw in positive angle direction
     * @param x End point X
     * @param y End point Y
     */
    arcTo(rx: number, ry: number, rotation: number, largeArc: boolean, sweep: boolean, x: number, y: number): this {
        this.commands.push(`A ${rx} ${ry} ${rotation} ${largeArc ? 1 : 0} ${sweep ? 1 : 0} ${x} ${y}`)
        return this
    }

    /**
     * Close the current subpath (draw a line back to the start)
     */
    close(): this {
        this.commands.push("Z")
        return this
    }

    /**
     * Add a rectangle
     */
    rect(x: number, y: number, width: number, height: number): this {
        return this
            .moveTo(x, y)
            .horizontalTo(x + width)
            .verticalTo(y + height)
            .horizontalTo(x)
            .close()
    }

    /**
     * Add a rounded rectangle
     */
    roundRect(x: number, y: number, width: number, height: number, radius: number): this {
        const r = Math.min(radius, width / 2, height / 2)
        return this
            .moveTo(x + r, y)
            .horizontalTo(x + width - r)
            .arcTo(r, r, 0, false, true, x + width, y + r)
            .verticalTo(y + height - r)
            .arcTo(r, r, 0, false, true, x + width - r, y + height)
            .horizontalTo(x + r)
            .arcTo(r, r, 0, false, true, x, y + height - r)
            .verticalTo(y + r)
            .arcTo(r, r, 0, false, true, x + r, y)
            .close()
    }

    /**
     * Add a circle
     */
    circle(cx: number, cy: number, r: number): this {
        return this
            .moveTo(cx + r, cy)
            .arcTo(r, r, 0, true, true, cx - r, cy)
            .arcTo(r, r, 0, true, true, cx + r, cy)
            .close()
    }

    /**
     * Add an ellipse
     */
    ellipse(cx: number, cy: number, rx: number, ry: number): this {
        return this
            .moveTo(cx + rx, cy)
            .arcTo(rx, ry, 0, true, true, cx - rx, cy)
            .arcTo(rx, ry, 0, true, true, cx + rx, cy)
            .close()
    }

    /**
     * Clear all commands
     */
    clear(): this {
        this.commands = []
        return this
    }

    /**
     * Get the SVG path string
     */
    toString(): string {
        return this.commands.join(" ")
    }

    /**
     * Alias for toString() - for compatibility with React props
     */
    build(): string {
        return this.toString()
    }
}

/**
 * Create a path for a cubic bezier edge between two points
 * Useful for node graph edges
 */
export function createBezierEdge(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    curvature: number = 0.5
): string {
    const dx = x2 - x1
    const cp1x = x1 + dx * curvature
    const cp2x = x2 - dx * curvature

    return new PathBuilder()
        .moveTo(x1, y1)
        .cubicTo(cp1x, y1, cp2x, y2, x2, y2)
        .toString()
}

/**
 * Create a path for a bezier edge where each endpoint extends perpendicular
 * to its side before curving to the other endpoint.
 * Use this when ports can be on any side of a node (not just left/right).
 */
export function createDirectedBezierEdge(
    x1: number,
    y1: number,
    fromSide: "left" | "right" | "top" | "bottom",
    x2: number,
    y2: number,
    toSide: "left" | "right" | "top" | "bottom",
): string {
    // Clamp perpendicular extension to half the endpoint distance so ports that
    // sit close together don't produce an oversized bulge / crossover loop.
    const baseOffset = 90
    const offset = Math.min(baseOffset, Math.hypot(x2 - x1, y2 - y1) * 0.5)

    const dirOffset = (side: "left" | "right" | "top" | "bottom"): [number, number] => {
        switch (side) {
            case "right": return [offset, 0]
            case "left": return [-offset, 0]
            case "bottom": return [0, offset]
            case "top": return [0, -offset]
        }
    }

    const [cp1dx, cp1dy] = dirOffset(fromSide)
    const [cp2dx, cp2dy] = dirOffset(toSide)

    return new PathBuilder()
        .moveTo(x1, y1)
        .cubicTo(x1 + cp1dx, y1 + cp1dy, x2 + cp2dx, y2 + cp2dy, x2, y2)
        .toString()
}

export default PathBuilder
