// Hand painting a model (docs/design/3d-hand-paint-workflow.md, items 1-3):
// the 3D views draw the picture as a game would (Lit, Unlit, Value, and
// Pixels for nearest texels); an Alt-click takes the paint colour off the
// model, not the lit screen colour; and a stroke shows on the model while it
// is being made, in the editor's views and on the Mesh node's preview, before
// the pipeline settles.

import React from "react"
import {
    describeIf, test, expect, afterEach, flushAll, advanceFrames, mountTestHarness, getRect, pixelAt, pressKey, waitFor, gesture, pointerSequence,
} from "./framework"
import type { RGBA } from "./framework"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/node-graph/types"
import { releaseAllMeshes, meshViewLook } from "../src/mesh"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { MESH_VIEW, host, mountBoard, openEditor, centre, settle, clickIn, dragIn, state } from "./mesh-editor-harness"

const SIDE = 16

/** A picture from a colour per texel (x right, y down). */
function picture(at: (x: number, y: number) => [number, number, number]): string {
    const px = new Uint8Array(SIDE * SIDE * 4)
    for (let y = 0; y < SIDE; y++) {
        for (let x = 0; x < SIDE; x++) {
            const [r, g, b] = at(x, y)
            px.set([r, g, b, 255], (y * SIDE + x) * 4)
        }
    }
    return magerie.gpu!.createTextureFromRGBA(px, SIDE, SIDE)
}

const QUADRANTS: Array<[number, number, number]> = [[230, 40, 40], [40, 200, 60], [50, 70, 230], [250, 210, 30]]
const quadrant = (x: number, y: number) => QUADRANTS[(y < SIDE / 2 ? 0 : 2) + (x < SIDE / 2 ? 0 : 1)]

/** Three points on the framed cube, clear of the gizmo: its left, right and top faces. */
function faces(): RGBA[] {
    const c = centre()
    return [pixelAt(c.x - 40, c.y + 30), pixelAt(c.x + 40, c.y + 30), pixelAt(c.x, c.y - 170)]
}

function near(p: RGBA, rgb: [number, number, number], tolerance: number): string {
    const off = Math.max(Math.abs(p.r - rgb[0]), Math.abs(p.g - rgb[1]), Math.abs(p.b - rgb[2]))
    return off <= tolerance ? "near" : `off by ${off}: ${JSON.stringify(p)} vs ${JSON.stringify(rgb)}`
}

function hexToRgb(hex: string): [number, number, number] {
    return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
}

function cleanUp(): void {
    for (const id of host.textures.values()) magerie.gpu!.releaseTexture(id)
    host.textures = new Map()
    host.revisions = new Map()
    host.liveCanvases = new Map()
    host.picked = []
    releaseAllMeshes()
}

describeIf(MESH_VIEW, "3D editor - hand painting: shading, Pixels, the colour pick, the live picture", () => {
    afterEach(cleanUp)

    test("Lit shades each face; Unlit (9) draws the picture as stored; Value (0) its luma; Lit (8) again", () => {
        const colour: [number, number, number] = [200, 100, 50]
        host.textures = new Map([["m1", picture(() => colour)]])
        mountBoard()
        openEditor()
        const lit = faces()
        // The premise: lit, the three faces differ.
        const spread = Math.max(...lit.map(p => p.r)) - Math.min(...lit.map(p => p.r))
        expect(spread).toBeGreaterThan(15)

        pressKey("z", "KeyZ")

        pressKey("9", "Digit9")
        settle()
        expect(meshViewLook("m1").shading).toBe("unlit")
        for (const p of faces()) expect(near(p, colour, 3)).toBe("near")

        pressKey("z", "KeyZ")

        pressKey("0", "Digit0")
        settle()
        const luma = Math.round(0.2126 * colour[0] + 0.7152 * colour[1] + 0.0722 * colour[2])
        for (const p of faces()) expect(near(p, [luma, luma, luma], 3)).toBe("near")

        pressKey("z", "KeyZ")

        pressKey("8", "Digit8")
        settle()
        const again = faces()
        for (let i = 0; i < 3; i++) expect(near(again[i], [lit[i].r, lit[i].g, lit[i].b], 2)).toBe("near")
    })

    test("Pixels (P) samples the picture nearest: no blend between texels", () => {
        // A 4 by 4 checker, each cell 4 texels magnified to some 60 points:
        // bilinear blends a texel wide at each cell edge, nearest not at all.
        host.textures = new Map([["m1", picture((x, y) => ((x >> 2) + (y >> 2)) % 2 === 0 ? [0, 0, 0] : [255, 255, 255])]])
        mountBoard()
        openEditor()
        pressKey("z", "KeyZ")
        pressKey("9", "Digit9")
        settle()
        const c = centre()
        const midTones = () => {
            let mid = 0, all = 0
            // Across the left face, below the gizmo.
            for (let x = c.x - 200; x <= c.x - 30; x += 1) {
                const p = pixelAt(x, c.y + 150)
                all++
                if (p.r > 40 && p.r < 215) mid++
            }
            return mid / all
        }
        const smooth = midTones()
        pressKey("z", "KeyZ")
        pressKey("p", "KeyP")
        settle()
        expect(meshViewLook("m1").pixels).toBe(true)
        const blocky = midTones()
        expect(smooth).toBeGreaterThan(0.15)
        expect(blocky).toBeLessThan(smooth / 4)
    })

    test("Alt-click picks the picture's colour under the pointer, not the lit one; an Alt drag still orbits", () => {
        host.textures = new Map([["m1", picture(quadrant)]])
        mountBoard()
        openEditor()
        const c = centre()
        const at = { x: c.x - 40, y: c.y + 30 }
        // Lit: the screen colour is shaded, so a screen pick would be off.
        clickIn(at, magerie.Modifier.Alt)
        settle()
        expect(host.picked.length).toBe(1)
        const picked = hexToRgb(host.picked[0])
        expect(QUADRANTS.some(q => near({ r: picked[0], g: picked[1], b: picked[2], a: 255 }, q, 1) === "near") ? "a quadrant" : `#${host.picked[0]}`).toBe("a quadrant")
        expect(state().drag).toBe("none")
        // Unlit and Pixels: the screen shows the texel as stored, and the pick matches it.
        pressKey("z", "KeyZ")
        pressKey("9", "Digit9")
        pressKey("z", "KeyZ")
        pressKey("p", "KeyP")
        settle()
        const seen = pixelAt(at.x, at.y)
        expect(near(seen, picked, 3)).toBe("near")

        // Over empty space: nothing.
        const r = getRect("mesh-editor-viewport")
        clickIn({ x: r.x + 30, y: r.y + r.height - 30 }, magerie.Modifier.Alt)
        settle()
        expect(host.picked.length).toBe(1)

        // A drag with Alt orbits and picks nothing.
        const yaw = state().camera.yaw
        dragIn(c, 80, 0, 0, magerie.Modifier.Alt)
        settle()
        expect(Math.abs(state().camera.yaw - yaw)).toBeGreaterThan(10)
        expect(host.picked.length).toBe(1)
    })

    test("the live canvas shows on the model before the albedo settles; guide layers stay out; the settle hands back", () => {
        const red: [number, number, number] = [230, 40, 40]
        host.textures = new Map([["m1", picture(() => red)]])
        mountBoard()
        openEditor()
        pressKey("z", "KeyZ")
        pressKey("9", "Digit9")
        // After the mount: a mount frees the canvases a test left.
        const canvas = magerie.canvas!.create(SIDE, SIDE)!
        try {
            const base = canvas.addLayer()
            host.liveCanvases = new Map([["m1", canvas.id]])
            host.notify()
            settle()
            const c = centre()
            const at = () => pixelAt(c.x - 40, c.y + 30)
            // Nothing painted since the albedo settled: the albedo.
            expect(near(at(), red, 3)).toBe("near")

            // A stroke lands on the canvas: blue, with no settle.
            magerie.gpu!.clearTexture(canvas.layerTextureId(base), 50 / 255, 70 / 255, 230 / 255, 1)
            canvas.markCompositeDirty()
            settle()
            expect(near(at(), [50, 70, 230], 3)).toBe("near")

            // A guide on top (the UV Layout): shown on the board, not on the model.
            const guide = canvas.addLayer({ guide: true })
            magerie.gpu!.clearTexture(canvas.layerTextureId(guide), 40 / 255, 200 / 255, 60 / 255, 1)
            canvas.markCompositeDirty()
            settle()
            expect(near(at(), [50, 70, 230], 3)).toBe("near")
            canvas.setLayerProps(guide, { guide: false })
            settle()
            expect(near(at(), [40, 200, 60], 3)).toBe("near")

            // The node settles: its albedo takes over again (red here, as
            // the test's pipeline never ran).
            host.revisions = new Map([["m1", 1]])
            host.notify()
            settle()
            expect(near(at(), red, 3)).toBe("near")
        } finally {
            host.liveCanvases = new Map()
            canvas.release()
        }
    })
}, { platformGated: !MESH_VIEW })

// The board: a real Picture, Material and Mesh, wired up, with the brush out.
// The pipeline never runs during the stroke, so the preview can only change
// through the live picture.

const live: { pipe: UsePipelineResult | null } = { pipe: null }

function toExec(n: GraphNode): ExecutableNode {
    return { ...n, params: (n.params ?? {}) as ExecutableNode["params"] } as ExecutableNode
}

function Board({ graph }: { graph: Graph }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    live.pipe = pipe
    React.useEffect(() => {
        pipe.setGraph(graph.nodes.map(toExec), graph.connections)
    // Once, as a document opens.
    }, [])
    return <NodeGraphTestWrapper initialGraph={graph} playbackStore={pipe.playbackStore} initialViewport={{ x: 0, y: 0, scale: 1 }} toolMode="brush" />
}

describeIf(MESH_VIEW, "the Mesh node's preview during a stroke", () => {
    afterEach(() => {
        live.pipe = null
        releaseAllMeshes()
    })

    test("a stroke on the wired Picture shows on the Mesh node's preview before pointer-up, with no pipeline pass", async () => {
        const graph: Graph = {
            nodes: [
                createGraphNode({ type: "mesh", id: "msh", x: 40, y: 60, label: "Mesh" }),
                createGraphNode({ type: "image", id: "pic", x: 420, y: 60, label: "Picture" }),
                createGraphNode({ type: "material", id: "mat", x: 840, y: 60, label: "Material" }),
            ],
            connections: [
                { id: "c1", fromNodeId: "pic", fromPortId: "out-image", toNodeId: "mat", toPortId: "in-albedo" },
                { id: "c2", fromNodeId: "mat", fromPortId: "out-material", toNodeId: "msh", toPortId: "in-material" },
            ],
        }
        mountTestHarness(<Board graph={graph} />)
        flushAll()
        await live.pipe!.execute(true)
        advanceFrames(4)
        flushAll()

        const r = getRect("mesh-preview-msh")
        const darkness = () => {
            let sum = 0
            for (let i = 1; i < 10; i++) for (let j = 1; j < 10; j++) {
                const p = pixelAt(r.x + r.width * i / 10, r.y + r.height * j / 10)
                sum += 765 - (p.r + p.g + p.b)
            }
            return sum
        }
        // The white picture on the cube, settled.
        await waitFor(() => { const p = pixelAt(r.x + r.width * 0.35, r.y + r.height * 0.55); return p.r > 150 && p.g > 150 }, { timeout: 2000 })
        const before = darkness()

        // A zigzag over the whole picture, the pen still down.
        const p = getRect("node-pic")
        const stroke = gesture().down(p.x + 20, p.y + 40)
        for (let k = 0; k < 6; k++) stroke.moveTo(k % 2 === 0 ? p.x + p.width - 20 : p.x + 20, p.y + 40 + (p.height - 80) * (k + 1) / 6, { steps: 8 })
        stroke.run()
        advanceFrames(3)
        flushAll()
        const during = darkness()
        pointerSequence([{ type: "up", x: p.x + 20, y: p.y + p.height - 40 }])
        expect(during - before).toBeGreaterThan(400)
    })
}, { platformGated: !MESH_VIEW })
