// Brush clone helper — pure structural tests
//
// cloneBrushWithDeps powers the Omni Assets grid's "click to clone a
// brush" gesture. The helper produces structural data only — fresh
// nodes / connections / asset-transfer records — so we can exercise
// it without mounting the app.

import { describe, test, expect } from "./framework"
import { cloneBrushWithDeps } from "../src/cloning"
import type { GraphNode, Connection } from "../src/graph-model"

function brush(id: string, params: Record<string, unknown> = {}): GraphNode {
    return {
        id,
        type: "brush",
        x: 100,
        y: 100,
        label: "Charcoal",
        inputs: [
            { id: `${id}-in-shape`, name: "Shape", type: "image" },
            { id: `${id}-in-grain`, name: "Grain", type: "image" },
        ],
        outputs: [],
        params,
    } as GraphNode
}

function image(id: string, assetRef?: string): GraphNode {
    return {
        id,
        type: "image",
        x: 0,
        y: 0,
        label: "Image",
        inputs: [{ id: `${id}-in-image`, name: "Image", type: "image" }],
        outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { assetRef: assetRef ?? "", canvasWidth: 1024, canvasHeight: 1024 } as never,
    } as GraphNode
}

function conn(from: string, fromPort: string, to: string, toPort: string): Connection {
    return { id: `conn-${from}-${to}`, fromNodeId: from, fromPortId: fromPort, toNodeId: to, toPortId: toPort }
}

describe("cloneBrushWithDeps — basic shape", () => {
    test("clones the brush with a fresh id and no instanceOf", () => {
        const b = brush("brush-src", { sizeMin: 0.3, sizeMax: 0.9 })
        ;(b as { instanceOf?: string }).instanceOf = "should-be-stripped"
        const result = cloneBrushWithDeps(b, [b], [])
        expect(result.nodes.length).toBe(1)
        const clone = result.nodes[0]
        expect(clone.type).toBe("brush")
        expect(clone.id).not.toBe("brush-src")
        expect((clone as { instanceOf?: string }).instanceOf).toBeUndefined()
        // Params survive the clone (deep-copied).
        expect((clone.params as { sizeMin?: number }).sizeMin).toBe(0.3)
    })

    test("rewrites port ids to use the clone's new node id", () => {
        const b = brush("brush-src")
        const result = cloneBrushWithDeps(b, [b], [])
        const clone = result.nodes[0]
        for (const port of [...clone.inputs, ...clone.outputs]) {
            expect(port.id.startsWith(`${clone.id}-`)).toBe(true)
            expect(port.id.startsWith("brush-src-")).toBe(false)
        }
    })

    test("respects options.position", () => {
        const b = brush("b")
        const result = cloneBrushWithDeps(b, [b], [], { position: { x: 500, y: 250 } })
        expect(result.nodes[0].x).toBe(500)
        expect(result.nodes[0].y).toBe(250)
    })

    test("throws when given a non-brush node", () => {
        const i = image("img")
        let threw = false
        try {
            cloneBrushWithDeps(i, [i], [])
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
    })
})

describe("cloneBrushWithDeps — shape / grain dependencies", () => {
    test("clones the upstream Image wired into in-shape and connects it to the clone", () => {
        const b = brush("brush-src")
        const shape = image("shape-img", "assets/import-shape.jpg")
        const c = conn("shape-img", "shape-img-out-image", "brush-src", "brush-src-in-shape")

        const result = cloneBrushWithDeps(b, [b, shape], [c])

        // Brush + shape clone.
        expect(result.nodes.length).toBe(2)
        const cloneBrush = result.nodes[0]
        const cloneShape = result.nodes[1]
        expect(cloneShape.type).toBe("image")
        expect(cloneShape.id).not.toBe("shape-img")

        // Connection wired correctly.
        expect(result.connections.length).toBe(1)
        const cc = result.connections[0]
        expect(cc.fromNodeId).toBe(cloneShape.id)
        expect(cc.toNodeId).toBe(cloneBrush.id)
        expect(cc.toPortId).toBe(`${cloneBrush.id}-in-shape`)
    })

    test("clones both in-shape AND in-grain when both are wired", () => {
        const b = brush("brush-src")
        const shape = image("shape-img", "assets/import-shape.jpg")
        const grain = image("grain-img", "assets/import-grain.png")
        const c1 = conn("shape-img", "shape-img-out-image", "brush-src", "brush-src-in-shape")
        const c2 = conn("grain-img", "grain-img-out-image", "brush-src", "brush-src-in-grain")

        const result = cloneBrushWithDeps(b, [b, shape, grain], [c1, c2])

        expect(result.nodes.length).toBe(3)  // brush + 2 images
        expect(result.connections.length).toBe(2)
    })

    test("emits asset transfers for the brush thumbnail and dependency assetRefs", () => {
        const b = brush("brush-src", {
            previewThumbnail: "assets/thumb-brush-src.png",
        })
        const shape = image("shape-img", "assets/import-shape.jpg")
        const c = conn("shape-img", "shape-img-out-image", "brush-src", "brush-src-in-shape")

        const result = cloneBrushWithDeps(b, [b, shape], [c])

        // 2 transfers: thumbnail + shape image.
        expect(result.assetTransfers.length).toBe(2)
        const sourceIds = result.assetTransfers.map(t => t.sourceAssetId).sort()
        expect(sourceIds).toEqual(["import-shape.jpg", "thumb-brush-src.png"].sort())
        // Each transfer carries the AssetType the destination should
        // record under (so handle.writeAsset gets the right type).
        const types = result.assetTransfers.map(t => t.type).sort()
        expect(types).toEqual(["importedImage", "thumbnail"])
    })

    test("rewrites params to point at the new asset ids", () => {
        const b = brush("brush-src", { previewThumbnail: "assets/thumb-old.png" })
        const shape = image("shape-img", "assets/import-shape-old.jpg")
        const c = conn("shape-img", "shape-img-out-image", "brush-src", "brush-src-in-shape")

        const result = cloneBrushWithDeps(b, [b, shape], [c])

        const cloneBrush = result.nodes[0]
        const cloneShape = result.nodes[1]
        const newThumb = (cloneBrush.params as { previewThumbnail?: string }).previewThumbnail
        const newAssetRef = (cloneShape.params as { assetRef?: string }).assetRef

        // New refs must NOT match the source ids (re-keyed).
        expect(newThumb).not.toBe("assets/thumb-old.png")
        expect(newAssetRef).not.toBe("assets/import-shape-old.jpg")
        // ... and must match the dest asset ids in the transfer list.
        const thumbTransfer = result.assetTransfers.find(t => t.type === "thumbnail")
        const imgTransfer = result.assetTransfers.find(t => t.type === "importedImage")
        expect(newThumb).toBe(`assets/${thumbTransfer?.destAssetId}`)
        expect(newAssetRef).toBe(`assets/${imgTransfer?.destAssetId}`)
    })

    test("non-Image upstream is skipped (out of contract for brush input)", () => {
        const b = brush("brush-src")
        const noise = { ...image("noise-src"), type: "noise" } as GraphNode
        const c = conn("noise-src", "noise-src-out-image", "brush-src", "brush-src-in-shape")

        const result = cloneBrushWithDeps(b, [b, noise], [c])

        // Only the brush is cloned; noise upstream is ignored.
        expect(result.nodes.length).toBe(1)
        expect(result.connections.length).toBe(0)
    })

    test("brush with no connections clones cleanly with no dependencies", () => {
        const b = brush("brush-src")
        const result = cloneBrushWithDeps(b, [b], [])
        expect(result.nodes.length).toBe(1)
        expect(result.connections.length).toBe(0)
        expect(result.assetTransfers.length).toBe(0)
    })

    test("connection toPortId can be the bare 'in-shape' form (un-prefixed)", () => {
        // Some older serializations / hand-built graphs use the bare
        // port id; the helper handles either shape.
        const b = brush("brush-src")
        const shape = image("shape-img")
        const c = conn("shape-img", "shape-img-out-image", "brush-src", "in-shape")

        const result = cloneBrushWithDeps(b, [b, shape], [c])
        expect(result.nodes.length).toBe(2)
        expect(result.connections.length).toBe(1)
    })

    test("bare port ids on the source nodes: the new wire still names real ports", () => {
        // Bare port ids are legal (cloning/ids.ts). The wire is always
        // written prefixed, so the clones' ports must be prefixed too, or
        // the wire dangles off both ends.
        const b: GraphNode = {
            ...brush("brush-src"),
            inputs: [
                { id: "in-shape", name: "Shape", type: "image" },
                { id: "in-grain", name: "Grain", type: "image" },
            ],
        }
        const shape: GraphNode = {
            ...image("shape-img"),
            inputs: [{ id: "in-image", name: "Image", type: "image" }],
            outputs: [{ id: "out-image", name: "Image", type: "image" }],
        }
        const c = conn("shape-img", "out-image", "brush-src", "in-shape")

        const result = cloneBrushWithDeps(b, [b, shape], [c])
        expect(result.connections.length).toBe(1)   // liveness: the dep was found
        const [cloneBrush, cloneShape] = result.nodes
        const wire = result.connections[0]
        expect(cloneShape.outputs.map(p => p.id)).toContain(wire.fromPortId)
        expect(cloneBrush.inputs.map(p => p.id)).toContain(wire.toPortId)
    })

    test("deep-clones params so source mutations don't leak into the clone", () => {
        const sourceParams = { previewStroke: { points: [{ x: 0, y: 0, pressure: 1 }], sizeRatio: 1, aspect: 1, opacity: 1 } }
        const b = brush("brush-src", sourceParams)
        const result = cloneBrushWithDeps(b, [b], [])
        // Mutate source after cloning.
        sourceParams.previewStroke.points.push({ x: 99, y: 99, pressure: 0 })
        const clone = result.nodes[0]
        const cloneStroke = (clone.params as { previewStroke?: { points: unknown[] } }).previewStroke
        expect(cloneStroke?.points.length).toBe(1)
    })
})

describe("cloneBrushWithDeps — instance-deps mode (options.instanceRef)", () => {
    test("clones the brush but instances its Image deps against the library ref", () => {
        const b = brush("brush-src", { sizeMin: 0.4, previewThumbnail: "assets/thumb.png" })
        const shape = image("shape-img", "assets/import-shape.jpg")
        const c = conn("shape-img", "shape-img-out-image", "brush-src", "brush-src-in-shape")
        const result = cloneBrushWithDeps(b, [b, shape], [c], {
            instanceRef: { kind: "mal", id: "brush-src" },
        })
        const newBrush = result.nodes[0]
        const instShape = result.nodes[1]
        // Brush is CLONED — no library back-ref, params a local editable copy.
        expect((newBrush as { instanceOf?: string }).instanceOf).toBeUndefined()
        expect((newBrush.params as { sizeMin?: number }).sizeMin).toBe(0.4)
        // The brush's own thumbnail is cloned (re-keyed + queued for copy), not
        // referenced from MAL.
        const thumb = (newBrush.params as { previewThumbnail?: string }).previewThumbnail
        expect(thumb?.startsWith("assets/")).toBe(true)
        expect(thumb).not.toBe("assets/thumb.png")
        // The dep IS instanced: back-refs the source Image node + references the
        // library blob.
        expect((instShape as { instanceOf?: string }).instanceOf).toBe("mal:shape-img")
        expect((instShape.params as { assetRef?: string }).assetRef).toBe("mal:import-shape.jpg")
        // Only the brush thumbnail is copied; the instanced dep texture isn't.
        expect(result.assetTransfers.length).toBe(1)
        expect(result.assetTransfers[0].type).toBe("thumbnail")
        // Dep is still wired into the brush.
        expect(result.connections.length).toBe(1)
        expect(result.connections[0].toNodeId).toBe(newBrush.id)
    })

    test("still regenerates ids + port prefixes (the brush clone is a distinct node)", () => {
        const b = brush("brush-src")
        const result = cloneBrushWithDeps(b, [b], [], {
            instanceRef: { kind: "mal", id: "brush-src" },
        })
        const newBrush = result.nodes[0]
        expect(newBrush.id).not.toBe("brush-src")
        for (const port of [...newBrush.inputs, ...newBrush.outputs]) {
            expect(port.id.startsWith(`${newBrush.id}-`)).toBe(true)
            expect(port.id.startsWith("brush-src-")).toBe(false)
        }
    })
})
