// A board to present (#848): five timeline cards on a spine, then a diagram,
// each a Frame, with the spine and the stems drawn loose on the board. Built
// for the Zero to Hero Triangle video and for the Present tests: the Frames go
// left to right, so Present steps through the timeline in order, and Home's
// overview has to take in the loose spine as well as the Frames.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"
import type { VectorAnchor, VectorPath, VectorPathStyle, TextObject } from "../graph-model"

const K = 0.5522847498
const FONT = "Helvetica"

export const CARD_W = 560
export const CARD_H = 360
export const CARD_Y = 460
const CARD_STEP = 700
export const SPINE_Y = 900

/** The diagram: a triangle over a pixel grid, lit where a pixel's centre
 *  passes all three edge tests. */
export const DIAGRAM = { x: 3640, y: 300, w: 1180, h: 800, cols: 18, rows: 10, cell: 60, gx: 50, gy: 150 }

const CARDS = [
    { year: "1963", title: "Sketchpad", line: "Ivan Sutherland draws on a screen with a light pen. Each line points at its two end points." },
    { year: "1965", title: "Bresenham's line", line: "Jack Bresenham picks the pixels of a straight line with integer steps alone." },
    { year: "1974", title: "The z-buffer", line: "Ed Catmull keeps a depth for every pixel, so the nearest surface wins." },
    { year: "1977", title: "The aliasing problem", line: "Frank Crow names the jaggies, and shows how to filter them away." },
    { year: "1980", title: "Ray tracing", line: "Turner Whitted follows each ray through mirrors and glass." },
]

const anchor = (x: number, y: number, inDx = 0, inDy = 0, outDx = 0, outDy = 0): VectorAnchor => ({ x, y, inDx, inDy, outDx, outDy })

function style(fill: string, stroke: string, strokeWidth: number, extra: Partial<VectorPathStyle> = {}): VectorPathStyle {
    return { fill, stroke, strokeWidth, strokeCap: "round", strokeJoin: "round", ...extra }
}

export interface TriangleTimelineIds {
    /** The Frames left to right: the order Present steps through them. */
    frames: string[]
}

export function buildTriangleTimeline(): DocumentGraph & { ids: TriangleTimelineIds } {
    const g = new FixtureBuilder()
    const paths: VectorPath[] = []
    const texts: TextObject[] = []
    const frames: string[] = []

    /** One Frame and its members, in paint order. */
    function frame(label: string, x: number, y: number, w: number, h: number, bg: string, draw: (member: {
        path(id: string, anchors: VectorAnchor[], closed: boolean, s: VectorPathStyle): void
        text(id: string, tx: number, ty: number, s: string, size: number, color: string, over?: Partial<TextObject>): void
    }) => void): void {
        const node = g.addNode({
            type: "vectorFrame", x, y, width: w, height: h, label,
            params: { width: w, height: h, backgroundColor: bg, clipContents: true, sizeMode: "fixed" },
        })
        const order: string[] = []
        draw({
            path(id, anchors, closed, s) {
                paths.push({ id: `${node.id}-${id}`, anchors, closed, style: s, frameId: node.id, order: order.length })
                order.push(`${node.id}-${id}`)
            },
            text(id, tx, ty, s, size, color, over = {}) {
                texts.push({ id: `${node.id}-${id}`, frameId: node.id, x: tx, y: ty, text: s, fontFamily: FONT, fontSize: size, color, order: order.length, ...over })
                order.push(`${node.id}-${id}`)
            },
        })
        ;(node.params as { memberOrder?: string[] }).memberOrder = order
        frames.push(node.id)
    }

    const circle = (cx: number, cy: number, r: number): VectorAnchor[] => {
        const k = K * r
        return [anchor(cx + r, cy, 0, -k, 0, k), anchor(cx, cy + r, k, 0, -k, 0), anchor(cx - r, cy, 0, k, 0, -k), anchor(cx, cy - r, -k, 0, k, 0)]
    }
    const poly = (pts: Array<[number, number]>) => pts.map(([x, y]) => anchor(x, y))

    CARDS.forEach((c, i) => {
        const x = 100 + i * CARD_STEP
        frame(`${c.year} ${c.title}`, x, CARD_Y, CARD_W, CARD_H, "#1b1d22", m => {
            m.text("year", x + 32, CARD_Y + 28, c.year, 72, "#ffd166", { fontWeight: 700 })
            m.text("title", x + 32, CARD_Y + 124, c.title, 34, "#f5f5f5", { fontWeight: 700 })
            m.text("line", x + 32, CARD_Y + 186, c.line, 22, "#c9ccd2", { maxWidth: CARD_W - 64 })
            // A small mark in the top-right corner.
            const mx = x + CARD_W - 150
            const my = CARD_Y + 40
            if (c.year === "1963") {
                const tri: Array<[number, number]> = [[mx + 10, my + 100], [mx + 110, my + 90], [mx + 50, my + 10]]
                m.path("tri", poly(tri), true, style("none", "#7fd1ff", 3))
                tri.forEach(([vx, vy], v) => m.path(`v${v}`, circle(vx, vy, 6), true, style("#7fd1ff", "none", 0)))
            } else if (c.year === "1965") {
                // The pixels a line from (0, 0) to (10, 7) steps through.
                for (let px = 0; px <= 10; px++) {
                    const py = Math.round(px * 7 / 10)
                    m.path(`px${px}`, poly([[mx + px * 12, my + 104 - py * 12], [mx + px * 12 + 12, my + 104 - py * 12], [mx + px * 12 + 12, my + 116 - py * 12], [mx + px * 12, my + 116 - py * 12]]), true, style("#3d6fd8", "#1b1d22", 1))
                }
                m.path("ideal", poly([[mx + 6, my + 110], [mx + 126, my + 26]]), false, style("none", "#ffd166", 2))
            } else if (c.year === "1974") {
                m.path("far", poly([[mx, my + 4], [mx + 84, my + 4], [mx + 84, my + 88], [mx, my + 88]]), true, style("#2b3a55", "#7fd1ff", 3))
                m.path("near", poly([[mx + 40, my + 44], [mx + 124, my + 44], [mx + 124, my + 128], [mx + 40, my + 128]]), true, style("#3d6fd8", "#ffd166", 3))
            } else if (c.year === "1977") {
                const steps: Array<[number, number]> = []
                for (let s = 0; s < 6; s++) steps.push([mx + s * 20, my + 110 - s * 18], [mx + (s + 1) * 20, my + 110 - s * 18])
                m.path("jaggy", poly(steps), false, style("none", "#ff6b6b", 4))
                m.path("smooth", poly([[mx, my + 120], [mx + 120, my + 12]]), false, style("none", "#7fd1ff", 3))
            } else {
                m.path("ball", circle(mx + 90, my + 70, 32), true, style("#2b3a55", "#7fd1ff", 3))
                m.path("ray", poly([[mx - 10, my + 10], [mx + 62, my + 56], [mx + 20, my + 118]]), false, style("none", "#ffd166", 3, { endMarker: "arrow" }))
            }
        })
        // The stem and the dot on the spine, loose on the board, under the
        // year (the card's title pill sits under its middle).
        const cx = x + 80
        paths.push({ id: `stem-${c.year}`, anchors: poly([[cx, CARD_Y + CARD_H], [cx, SPINE_Y]]), closed: false, style: style("none", "#8a8f98", 3) })
        paths.push({ id: `dot-${c.year}`, anchors: circle(cx, SPINE_Y, 14), closed: true, style: style("#ffd166", "none", 0) })
    })

    {
        const d = DIAGRAM
        const ox = d.x + d.gx
        const oy = d.y + d.gy
        const tri: Array<[number, number]> = [[1.6, 9.2], [16.6, 6.4], [7.2, 0.6]]
        const world = tri.map(([u, v]) => [ox + u * d.cell, oy + v * d.cell] as [number, number])
        const edge = (a: [number, number], b: [number, number], p: [number, number]) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
        const inside = (p: [number, number]) => {
            const e0 = edge(tri[0], tri[1], p), e1 = edge(tri[1], tri[2], p), e2 = edge(tri[2], tri[0], p)
            return (e0 >= 0 && e1 >= 0 && e2 >= 0) || (e0 <= 0 && e1 <= 0 && e2 <= 0)
        }
        frame("Rasterize", d.x, d.y, d.w, d.h, "#14161a", m => {
            m.text("title", ox, d.y + 40, "Inside all three edges", 40, "#f5f5f5", { fontWeight: 700 })
            m.text("line", ox, d.y + 96, "A pixel lights up when its centre passes three edge tests (Pineda, 1988).", 22, "#c9ccd2")
            for (let r = 0; r < d.rows; r++) {
                for (let c = 0; c < d.cols; c++) {
                    const lit = inside([c + 0.5, r + 0.5])
                    const x0 = ox + c * d.cell, y0 = oy + r * d.cell
                    m.path(`px-${r}-${c}`, poly([[x0, y0], [x0 + d.cell, y0], [x0 + d.cell, y0 + d.cell], [x0, y0 + d.cell]]), true, style(lit ? "#3d6fd8" : "none", "#3a3f48", 2))
                    if (!lit) m.path(`px-${r}-${c}-c`, circle(x0 + d.cell / 2, y0 + d.cell / 2, 3), true, style("#5a606b", "none", 0))
                }
            }
            m.path("tri", poly(world), true, style("none", "#ffd166", 4))
            world.forEach(([vx, vy], v) => m.path(`v${v}`, circle(vx, vy, 9), true, style("#ffd166", "none", 0)))
        })
    }

    // The spine, loose, pointing on into the diagram.
    paths.push({ id: "spine", anchors: poly([[0, SPINE_Y], [DIAGRAM.x - 40, SPINE_Y]]), closed: false, style: style("none", "#8a8f98", 4, { endMarker: "arrow" }) })

    const graph = g.build()
    graph.annotations = { strokes: [], paths, texts }
    return { ...graph, ids: { frames } }
}

export const triangleTimelineSpec: FixtureSpec = {
    name: "Triangle Timeline",
    description: "Five timeline cards and a rasterization diagram, each a Frame, on a spine drawn loose on the board: the board for Present (#848) and the Zero to Hero Triangle video.",
    outputPath: "fixtures/triangle-timeline.mage",
    build(): DocumentGraph {
        const { ids: _ids, ...graph } = buildTriangleTimeline()
        return graph
    },
}
