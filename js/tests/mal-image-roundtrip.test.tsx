// MAL — Image node assetRef roundtrip + lazy resolution
//
// 1. Build a fixture MAL .mage with one embedded image blob, load it as a
//    registry, and assert `extractBlobToTemp(id)` produces a real file
//    whose contents match what we wrote in. This is the lazy-resolution
//    seam — the same path the Image node executor uses at runtime.
// 2. Build a host .mage with an Image node whose params.assetRef points
//    at "mal:<id>", save, re-open, and assert the ref string survived
//    save/load unchanged. This is the data-side roundtrip — guarantees
//    user docs that reference MAL still resolve after a quit/relaunch.

import { describeIf, test, expect, beforeEach, afterEach } from "./framework"
import {
    hasArchive,
    createDocument,
    openDocument,
    generateAssetId,
    generateConnectionId,
    type DocumentGraph,
    type AnyDocumentNode,
} from "../src/document"
import { hasNativeFS, getFS } from "../src/fs"
import { loadMal } from "../src/mal"
import { malBrushNodeToPreset } from "../src/brush-library"
import { createGraphNode } from "../src/node-graph"

describeIf(hasArchive() && hasNativeFS(), "MAL Image lazy resolution + roundtrip", () => {
    let testDir: string
    let malPath: string
    let hostPath: string

    beforeEach(() => {
        const fs = getFS()
        const t = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
        testDir = fs.join(fs.tempDir, `magerie-mal-img-test-${t}`)
        fs.mkdir(testDir)
        malPath = fs.join(testDir, "fixture-mal.mage")
        hostPath = fs.join(testDir, "host.mage")
    })

    afterEach(async () => {
        const fs = getFS()
        if (testDir) await fs.deleteRecursive(testDir)
    })

    test("registry.extractBlobToTemp materializes the bytes on disk", () => {
        // Build a fixture MAL with one embedded image blob.
        const fixture = createDocument(malPath, "Fixture MAL")
        if (!fixture.ok) throw new Error(`createDocument failed: ${fixture.error.message}`)
        const handle = fixture.value
        const blobId = generateAssetId("importedImage", "png")
        const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).buffer  // not a real PNG, just a probe
        handle.writeAsset(blobId, "importedImage", payload)
        handle.save()
        handle.close()

        // Open via the MAL loader path (with the fixture path overriding the
        // bundled lookup) so we exercise the real registry code.
        const result = loadMal({ candidatePaths: [malPath] })
        if (!result.ok) throw new Error(`loadMal failed: ${result.error}`)
        const reg = result.registry
        try {
            const tempPath = reg.extractBlobToTemp(blobId)
            expect(tempPath).toBeDefined()
            if (!tempPath) return
            // Content equals what we wrote.
            const fs = getFS()
            const readBack = magerie.fs!.readFileBuffer(tempPath)
            expect(readBack.ok).toBe(true)
            if (!readBack.ok) return
            expect(Array.from(new Uint8Array(readBack.value))).toEqual([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
            // Calling twice returns the same path (cached).
            const tempPath2 = reg.extractBlobToTemp(blobId)
            expect(tempPath2).toBe(tempPath)
        } finally {
            reg.close()
        }
    })

    test("Image node with assetRef='mal:<id>' survives save/load", () => {
        const blobId = "test-image-001.png"
        const malRef = `mal:${blobId}`

        // Author a host doc with an Image node pointing at MAL.
        const created = createDocument(hostPath, "Host With MAL Image")
        if (!created.ok) throw new Error(`createDocument failed: ${created.error.message}`)
        const handle = created.value

        const node = createGraphNode({
            type: "image",
            x: 100,
            y: 100,
            label: "MAL-backed image",
            params: { assetRef: malRef },
        })
        const graph: DocumentGraph = {
            nodes: [{
                id: node.id,
                type: node.type,
                x: node.x,
                y: node.y,
                label: node.label,
                inputs: node.inputs,
                outputs: node.outputs,
                params: node.params ?? {},
                width: node.width,
                height: node.height,
                exported: node.exported,
            } as unknown as AnyDocumentNode],
            connections: [],
        }
        handle.updateGraph(graph)
        const saved = handle.save()
        expect(saved.ok).toBe(true)
        handle.close()

        // Re-open and inspect.
        const reopened = openDocument(hostPath)
        if (!reopened.ok) throw new Error(`openDocument failed: ${reopened.error.message}`)
        const docNodes = reopened.value.document.graph.nodes
        expect(docNodes.length).toBe(1)
        const reloaded = docNodes[0]
        expect(reloaded.type).toBe("image")
        expect((reloaded.params as { assetRef?: string }).assetRef).toBe(malRef)
    })

    test("registry.extractBlobToTemp returns null for an unknown blob id", () => {
        const fixture = createDocument(malPath, "Empty MAL")
        if (!fixture.ok) throw new Error(`createDocument failed: ${fixture.error.message}`)
        fixture.value.save()
        fixture.value.close()

        const result = loadMal({ candidatePaths: [malPath] })
        if (!result.ok) throw new Error(`loadMal failed: ${result.error}`)
        const reg = result.registry
        try {
            const out = reg.extractBlobToTemp("does-not-exist.png")
            expect(out).toBeNull()
        } finally {
            reg.close()
        }
    })

    test("getBrushShapePath resolves a brush's in-shape connection to a temp file", () => {
        // Author a fixture MAL with: 1 image (with bytes) → 1 brush
        // wired in-shape. Then verify the brush surfaces with a real
        // shapeAssetPath whose contents match what we wrote.
        const fixture = createDocument(malPath, "Fixture MAL with brush+shape")
        if (!fixture.ok) throw new Error(`createDocument failed: ${fixture.error.message}`)
        const handle = fixture.value

        const blobId = generateAssetId("importedImage", "png")
        const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6]).buffer
        handle.writeAsset(blobId, "importedImage", payload)

        const imageNode = createGraphNode({
            type: "image",
            x: 0,
            y: 0,
            label: "Shape",
            params: { assetRef: `assets/${blobId}` },
        })
        const brushNode = createGraphNode({
            type: "brush",
            x: 200,
            y: 0,
            label: "Test Brush",
        })
        brushNode.exported = true

        const graph: DocumentGraph = {
            nodes: [imageNode, brushNode].map(n => ({
                id: n.id,
                type: n.type,
                x: n.x,
                y: n.y,
                label: n.label,
                inputs: n.inputs,
                outputs: n.outputs,
                params: n.params ?? {},
                width: n.width,
                height: n.height,
                exported: n.exported,
            } as unknown as AnyDocumentNode)),
            connections: [{
                id: generateConnectionId(),
                fromNodeId: imageNode.id,
                fromPortId: `${imageNode.id}-out-image`,
                toNodeId: brushNode.id,
                toPortId: `${brushNode.id}-in-shape`,
            }],
        }
        handle.updateGraph(graph)
        handle.save()
        handle.close()

        // Open via loader.
        const result = loadMal({ candidatePaths: [malPath] })
        if (!result.ok) throw new Error(`loadMal failed: ${result.error}`)
        const reg = result.registry
        try {
            const shapePath = reg.getBrushShapePath(brushNode.id)
            expect(shapePath).toBeDefined()
            if (!shapePath) return
            const readBack = magerie.fs!.readFileBuffer(shapePath)
            expect(readBack.ok).toBe(true)
            if (!readBack.ok) return
            expect(Array.from(new Uint8Array(readBack.value))).toEqual([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6])

            // malBrushNodeToPreset(node, registry) bakes the path into definition.shapeAssetPath.
            const preset = malBrushNodeToPreset(reg.getNode(brushNode.id)!, reg)
            expect(preset.definition.shapeAssetPath).toBe(shapePath)
        } finally {
            reg.close()
        }
    })

    test("getBrushGrainPath resolves a brush's in-grain connection to a temp file", () => {
        // Twin of the in-shape test: 1 image (with bytes) → 1 brush wired
        // in-grain. The brush should surface with a real grainAssetPath whose
        // contents match what we wrote, and malBrushNodeToPreset should bake it.
        const fixture = createDocument(malPath, "Fixture MAL with brush+grain")
        if (!fixture.ok) throw new Error(`createDocument failed: ${fixture.error.message}`)
        const handle = fixture.value

        const blobId = generateAssetId("importedImage", "png")
        const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5, 4, 3, 2]).buffer
        handle.writeAsset(blobId, "importedImage", payload)

        const imageNode = createGraphNode({
            type: "image",
            x: 0,
            y: 0,
            label: "Grain",
            params: { assetRef: `assets/${blobId}` },
        })
        const brushNode = createGraphNode({
            type: "brush",
            x: 200,
            y: 0,
            label: "Test Brush",
        })
        brushNode.exported = true

        const graph: DocumentGraph = {
            nodes: [imageNode, brushNode].map(n => ({
                id: n.id,
                type: n.type,
                x: n.x,
                y: n.y,
                label: n.label,
                inputs: n.inputs,
                outputs: n.outputs,
                params: n.params ?? {},
                width: n.width,
                height: n.height,
                exported: n.exported,
            } as unknown as AnyDocumentNode)),
            connections: [{
                id: generateConnectionId(),
                fromNodeId: imageNode.id,
                fromPortId: `${imageNode.id}-out-image`,
                toNodeId: brushNode.id,
                toPortId: `${brushNode.id}-in-grain`,
            }],
        }
        handle.updateGraph(graph)
        handle.save()
        handle.close()

        const result = loadMal({ candidatePaths: [malPath] })
        if (!result.ok) throw new Error(`loadMal failed: ${result.error}`)
        const reg = result.registry
        try {
            const grainPath = reg.getBrushGrainPath(brushNode.id)
            expect(grainPath).toBeDefined()
            if (!grainPath) return
            const readBack = magerie.fs!.readFileBuffer(grainPath)
            expect(readBack.ok).toBe(true)
            if (!readBack.ok) return
            expect(Array.from(new Uint8Array(readBack.value))).toEqual([0x89, 0x50, 0x4e, 0x47, 5, 4, 3, 2])

            // No in-shape connection → shapeAssetPath stays undefined; the bake
            // surfaces grainAssetPath independently.
            const preset = malBrushNodeToPreset(reg.getNode(brushNode.id)!, reg)
            expect(preset.definition.grainAssetPath).toBe(grainPath)
            expect(preset.definition.shapeAssetPath).toBeUndefined()
        } finally {
            reg.close()
        }
    })

    test("dropped MAL brush (cloned brush + instanced shape image) survives save/load", () => {
        // The Phase B shape: a MAL brush drop lands a CLONED Brush node (no
        // instanceOf, local params) wired to its Shape Image node, which IS an
        // instance (`instanceOf: "mal:<id>"`, assetRef a `mal:<blob>` ref).
        // Author that node set, save, reopen, and assert the brush stays a
        // clone, the image stays a mal instance, and the wiring survived — the
        // data-side guarantee that the dropped brush resolves after a
        // quit/relaunch (the shape texture lazy-loads from MAL via the seam
        // above).
        const srcImageId = "mal-image-src-001"
        const blobRef = "mal:shape-blob-001.png"

        const created = createDocument(hostPath, "Host With MAL Brush Drop")
        if (!created.ok) throw new Error(`createDocument failed: ${created.error.message}`)
        const handle = created.value

        const imageNode = createGraphNode({
            type: "image",
            x: 0, y: 0,
            label: "Shape",
            params: { assetRef: blobRef },
        })
        imageNode.instanceOf = `mal:${srcImageId}`
        // The brush is a clone: no instanceOf, params are a local copy.
        const brushNode = createGraphNode({
            type: "brush",
            x: 200, y: 0,
            label: "Inker",
            params: { sizeMin: 0.003, sizeMax: 1 },
        })

        const graph: DocumentGraph = {
            nodes: [imageNode, brushNode].map(n => ({
                id: n.id,
                type: n.type,
                x: n.x,
                y: n.y,
                label: n.label,
                inputs: n.inputs,
                outputs: n.outputs,
                params: n.params ?? {},
                width: n.width,
                height: n.height,
                exported: n.exported,
                instanceOf: n.instanceOf,
            } as unknown as AnyDocumentNode)),
            connections: [{
                id: generateConnectionId(),
                fromNodeId: imageNode.id,
                fromPortId: `${imageNode.id}-out-image`,
                toNodeId: brushNode.id,
                toPortId: `${brushNode.id}-in-shape`,
            }],
        }
        handle.updateGraph(graph)
        expect(handle.save().ok).toBe(true)
        handle.close()

        // Re-open and assert the brush/dep shape survived intact.
        const reopened = openDocument(hostPath)
        if (!reopened.ok) throw new Error(`openDocument failed: ${reopened.error.message}`)
        const g = reopened.value.document.graph
        expect(g.nodes.length).toBe(2)
        const reBrush = g.nodes.find(n => n.type === "brush")!
        const reImage = g.nodes.find(n => n.type === "image")!
        // Brush stayed a clone (no library back-ref); image kept its MAL
        // back-ref (mal: refs are allowed in saved docs).
        expect((reBrush as { instanceOf?: string }).instanceOf).toBeUndefined()
        expect((reImage as { instanceOf?: string }).instanceOf).toBe(`mal:${srcImageId}`)
        // The brush's params stayed a local editable copy.
        expect((reBrush.params as { sizeMin?: number }).sizeMin).toBe(0.003)
        // The image still references the MAL blob (lazy-loads on resolve).
        expect((reImage.params as { assetRef?: string }).assetRef).toBe(blobRef)
        // The in-shape wiring survived.
        expect(g.connections.length).toBe(1)
        expect(g.connections[0].fromNodeId).toBe(reImage.id)
        expect(g.connections[0].toNodeId).toBe(reBrush.id)
        expect(g.connections[0].toPortId).toBe(`${reBrush.id}-in-shape`)
    })

    test("getBrushShapePath returns null when the brush has no in-shape connection", () => {
        const fixture = createDocument(malPath, "Brush only, no shape")
        if (!fixture.ok) throw new Error(`createDocument failed: ${fixture.error.message}`)
        const handle = fixture.value
        const brushNode = createGraphNode({ type: "brush", x: 0, y: 0, label: "Bare" })
        brushNode.exported = true
        const graph: DocumentGraph = {
            nodes: [{
                id: brushNode.id,
                type: brushNode.type,
                x: brushNode.x,
                y: brushNode.y,
                label: brushNode.label,
                inputs: brushNode.inputs,
                outputs: brushNode.outputs,
                params: brushNode.params ?? {},
                exported: brushNode.exported,
            } as unknown as AnyDocumentNode],
            connections: [],
        }
        handle.updateGraph(graph)
        handle.save()
        handle.close()

        const result = loadMal({ candidatePaths: [malPath] })
        if (!result.ok) throw new Error(`loadMal failed: ${result.error}`)
        const reg = result.registry
        try {
            expect(reg.getBrushShapePath(brushNode.id)).toBeNull()
            const preset = malBrushNodeToPreset(reg.getNode(brushNode.id)!, reg)
            expect(preset.shapeAssetPath).toBeUndefined()
        } finally {
            reg.close()
        }
    })
})
