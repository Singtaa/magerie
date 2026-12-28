// The nodes a .glb brings lie clear of each other (#1498): a file with several
// materials, opened as a Mesh, puts an Image and a Material node on the board
// for each, every one under the last by its own height. Read from the
// board's drop, "Open as one Mesh" and a drop of two files, against the room
// each node takes (its body and name tag) and against what is drawn.

import React from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, fileDrop, settle, advanceFrames, getRect, click } from "./framework"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { DocumentProvider } from "../src/context"
import { createDocument } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { Graph } from "../src/node-graph/types"
import type { GraphNode } from "../src/graph-model"
import { nodesOverlap } from "../src/node-graph"
import { releaseAllMeshes } from "../src/mesh"
import { releaseAllScenes } from "../src/scene"
import { manyMaterialGlb, realPng } from "./glb-standin"
import "../src/nodes"

const HAS_DROP = typeof magerie.injectFileDrop === "function" && magerie.mesh !== undefined && !!magerie.gpu

/** Five materials with a picture each: two pictures among them, so there are
 *  fewer Image nodes than Material nodes. */
const fiveMaterials = (): ArrayBuffer => manyMaterialGlb(5, i => ({ name: `m${i + 1}`, picture: realPng(i % 2 === 0 ? 0 : 1) }))

/** The same file as several things in one place: no skin, each panel a root. */
function asPlace(glb: ArrayBuffer): ArrayBuffer {
    const view = new DataView(glb), length = view.getUint32(12, true)
    const json = JSON.parse(String.fromCharCode(...new Uint8Array(glb, 20, length)))
    delete json.skins
    delete json.animations
    const roots: number[] = []
    json.nodes.forEach((n: { mesh?: number; skin?: number }, i: number) => {
        delete n.skin
        if (n.mesh !== undefined) roots.push(i)
    })
    json.scenes = [{ nodes: roots }]
    json.scene = 0
    let text = JSON.stringify(json)
    while (text.length % 4 !== 0) text += " "
    const rest = new Uint8Array(glb, 20 + length)
    const out = new Uint8Array(20 + text.length + rest.length), head = new DataView(out.buffer)
    out.set(new Uint8Array(glb, 0, 20))
    head.setUint32(8, out.length, true)
    head.setUint32(12, text.length, true)
    for (let i = 0; i < text.length; i++) out[20 + i] = text.charCodeAt(i)
    out.set(rest, 20 + text.length)
    return out.buffer
}

const box = (n: GraphNode) => ({ x: n.x, y: n.y, width: n.width!, height: n.height! })

/** The pairs whose rooms overlap, by label. */
function overlaps(nodes: GraphNode[]): string[] {
    return nodes.flatMap((a, i) => nodes.slice(i + 1).filter(b => nodesOverlap(box(a), box(b))).map(b => `${a.label} / ${b.label}`))
}

describeIf(HAS_DROP, "the nodes a .glb with several materials brings lie clear of each other", () => {
    let doc: DocumentHandle | null = null
    let dir = ""
    beforeEach(() => {
        releaseBoard()
        dir = magerie.fs.join(magerie.fs.tempDir, `glb nodes apart ${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const created = createDocument(magerie.fs.join(dir, "board.mage"), "board")
        if (!created.ok) throw new Error(`createDocument: ${created.error.message}`)
        doc = created.value
    })
    afterEach(() => {
        releaseBoard()
        releaseAllMeshes()
        releaseAllScenes()
        doc?.close()
        doc = null
        magerie.fs.deleteRecursive(dir)
    })

    function write(name: string, bytes: ArrayBuffer): string {
        const path = magerie.fs.join(dir, name)
        const w = magerie.fs.writeFileBuffer(path, bytes)
        if (!w.ok) throw new Error(`fixture write failed: ${w.error.message}`)
        return path
    }

    async function drop(paths: string[], type: string): Promise<() => Graph> {
        const appliedRef: React.MutableRefObject<Graph | null> = { current: null }
        mountTestHarness(
            <DocumentProvider handle={doc!}>
                <GraphContentAreaBoard graph={{ nodes: [], connections: [] }} activeTool="pointer" appliedRef={appliedRef} />
            </DocumentProvider>
        )
        advanceFrames(3)
        expect(fileDrop("node-graph", paths)).toBe(true)
        await settle(`the drop's ${type}`, () => appliedRef.current?.nodes.filter(n => n.type === type).length === paths.length)
        return () => appliedRef.current!
    }

    const count = (g: Graph, type: string) => g.nodes.filter(n => n.type === type).length

    /** The nodes `mesh` brought: its Materials, and the Images they draw. */
    function broughtBy(g: Graph, mesh: GraphNode): GraphNode[] {
        const from = (id: string) => g.connections.filter(c => c.toNodeId === id).map(c => g.nodes.find(n => n.id === c.fromNodeId)!)
        const materials = from(mesh.id)
        return [...new Set([...materials, ...materials.flatMap(m => from(m.id))])]
    }

    test("dropped: five Materials and their two Images, none on another, as drawn too", async () => {
        const g = (await drop([write("panels.glb", fiveMaterials())], "mesh"))()
        expect([count(g, "material"), count(g, "image")]).toEqual([5, 2])
        expect(overlaps(g.nodes)).toEqual([])
        // The heights the step comes from are the ones on screen.
        advanceFrames(3)
        const materials = g.nodes.filter(n => n.type === "material").sort((a, b) => a.y - b.y)
        const drawn = materials.map(m => getRect(`node-${m.id}`))
        for (let i = 1; i < drawn.length; i++) expect(drawn[i].y).toBeGreaterThan(drawn[i - 1].y + drawn[i - 1].height)
        // An Image starts level with the first Material that draws it.
        const mesh = g.nodes.find(n => n.type === "mesh")!
        expect(materials[0].y).toBe(mesh.y)
        for (const image of g.nodes.filter(n => n.type === "image")) expect(materials.some(m => m.y === image.y)).toBe(true)
    })

    test("a picture and a glow picture for each of three materials: six Images in their column, none on another", async () => {
        // Bytes past a PNG's end make it another picture that reads the same.
        const own = (n: number) => { const png = realPng(0), out = new Uint8Array(png.length + n); out.set(png); return out }
        const glb = manyMaterialGlb(3, i => ({ name: `m${i + 1}`, picture: own(2 * i), glow: { picture: own(2 * i + 1) } }))
        const g = (await drop([write("lamps.glb", glb)], "mesh"))()
        expect([count(g, "material"), count(g, "image")]).toEqual([3, 6])
        expect(overlaps(g.nodes)).toEqual([])
    })

    test("a Scene opened as one Mesh: the same", async () => {
        const graph = await drop([write("place.glb", asPlace(fiveMaterials()))], "scene")
        const button = `scene-open-as-mesh-${graph().nodes[0].id}`
        await settle("the way back", () => {
            try { return getRect(button).width > 0 } catch { return false }
        })
        click(button)
        await settle("the Mesh", () => count(graph(), "mesh") === 1)
        expect([count(graph(), "scene"), count(graph(), "material"), count(graph(), "image")]).toEqual([0, 5, 2])
        expect(overlaps(graph().nodes)).toEqual([])
    })

    test("two files in one drop: each keeps its own nodes to its left, and neither lies on the other", async () => {
        const g = (await drop([write("one.glb", fiveMaterials()), write("two.glb", fiveMaterials())], "mesh"))()
        expect([count(g, "material"), count(g, "image")]).toEqual([10, 4])
        expect(overlaps(g.nodes)).toEqual([])
        const meshes = g.nodes.filter(n => n.type === "mesh")
        const places = meshes.map(mesh => {
            const own = broughtBy(g, mesh)
            expect(own.length).toBe(7)
            return own.map(n => [Math.round(n.x - mesh.x), Math.round(n.y - mesh.y)])
        })
        expect(places[0]).toEqual(places[1])
        expect(places[0].every(([dx, dy]) => dx < 0 && dy >= 0)).toBe(true)
    })

    test("five files in one drop: a second row lies below every node of the first", async () => {
        const g = (await drop([1, 2, 3, 4, 5].map(i => write(`file ${i}.glb`, fiveMaterials())), "mesh"))()
        expect(count(g, "material")).toBe(25)
        expect(overlaps(g.nodes)).toEqual([])
    })
})
