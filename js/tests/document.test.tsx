// Document Format Tests
// Tests for document types, migrations, and I/O

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { getFS, hasNativeFS } from "../src/fs"
import {
    // Types
    CURRENT_SCHEMA_VERSION,
    generateNodeId,
    generateConnectionId,
    generateAssetId,
    // Node params
    getDefaultParams,
    getDisplayName,
    getCategory,
    // Migrations
    compareVersions,
    isVersionLessThan,
    validateDocument,
    migrateDocument,
    // I/O
    hasArchive,
    createNewDocument,
    createDocument,
    openDocument,
    openDocumentForEdit,
    openDocumentReadOnly,
    copyAssetBlobs,
} from "../src/document"
import type { MagerieDocument, SchemaVersion } from "../src/document"
import { getNodeRegistry } from "../src/nodes"

// ID Generation Tests

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe("ID Generation", () => {
    test("generateNodeId creates unique IDs", () => {
        const ids = new Set<string>()
        for (let i = 0; i < 100; i++) {
            ids.add(generateNodeId())
        }
        expect(ids.size).toBe(100)
    })

    test("generateNodeId returns UUID v4 format", () => {
        for (let i = 0; i < 20; i++) {
            const id = generateNodeId()
            expect(UUID_V4_REGEX.test(id)).toBe(true)
        }
    })

    test("generateConnectionId creates unique IDs", () => {
        const ids = new Set<string>()
        for (let i = 0; i < 100; i++) {
            ids.add(generateConnectionId())
        }
        expect(ids.size).toBe(100)
    })

    test("generateConnectionId returns UUID v4 format", () => {
        for (let i = 0; i < 20; i++) {
            const id = generateConnectionId()
            expect(UUID_V4_REGEX.test(id)).toBe(true)
        }
    })

    test("generateAssetId includes type prefix", () => {
        expect(generateAssetId("canvasData", "png").startsWith("canvas-")).toBe(true)
        expect(generateAssetId("importedImage", "jpg").startsWith("import-")).toBe(true)
        expect(generateAssetId("thumbnail", "png").startsWith("thumb-")).toBe(true)
    })

    test("generateAssetId includes extension", () => {
        expect(generateAssetId("canvasData", "png").endsWith(".png")).toBe(true)
        expect(generateAssetId("importedImage", "jpg").endsWith(".jpg")).toBe(true)
    })
})

// Node Params Tests

describe("Node Parameters", () => {
    test("getDefaultParams returns defaults for all node types", () => {
        expect(getDefaultParams("noise")).toBeDefined()
        expect(getDefaultParams("blur")).toBeDefined()
        expect(getDefaultParams("colorAdjust")).toBeDefined()
        expect(getDefaultParams("image")).toBeDefined()
        expect(getDefaultParams("export")).toBeDefined()
    })

    test("getDefaultParams image has required fields", () => {
        const image = getDefaultParams("image")
        expect(image.assetRef).toBe("")
    })

    test("getDefaultParams blur has sensible defaults", () => {
        const blur = getDefaultParams("blur")
        expect(blur.radius).toBe(5)
        expect(blur.quality).toBe("medium")
    })

    test("getDisplayName returns correct names", () => {
        expect(getDisplayName("noise")).toBe("Noise")
        expect(getDisplayName("blur")).toBe("Blur")
        expect(getDisplayName("colorAdjust")).toBe("Brightness/Contrast")
    })

    test("getCategory categorizes correctly", () => {
        expect(getCategory("image")).toBe("INPUT")
        expect(getCategory("blur")).toBe("FILTERS")
        expect(getCategory("export")).toBe("OUTPUT")
        expect(getCategory("noise")).toBe("GENERATORS")
    })
})

// Version Comparison Tests

describe("Version Comparison", () => {
    test("compareVersions handles equal versions", () => {
        expect(compareVersions("1.0.0", "1.0.0")).toBe(0)
        expect(compareVersions("2.5.3", "2.5.3")).toBe(0)
    })

    test("compareVersions handles major differences", () => {
        expect(compareVersions("1.0.0", "2.0.0")).toBeLessThan(0)
        expect(compareVersions("2.0.0", "1.0.0")).toBeGreaterThan(0)
    })

    test("compareVersions handles minor differences", () => {
        expect(compareVersions("1.0.0", "1.1.0")).toBeLessThan(0)
        expect(compareVersions("1.2.0", "1.1.0")).toBeGreaterThan(0)
    })

    test("compareVersions handles patch differences", () => {
        expect(compareVersions("1.0.0", "1.0.1")).toBeLessThan(0)
        expect(compareVersions("1.0.5", "1.0.1")).toBeGreaterThan(0)
    })

    test("isVersionLessThan orders migration steps", () => {
        expect(isVersionLessThan("2.0.0", "2.1.0")).toBe(true)
        expect(isVersionLessThan("2.1.0", "2.0.0")).toBe(false)
    })
})

// Document Validation Tests

describe("Document Validation", () => {
    test("validateDocument passes valid document", () => {
        const doc = createNewDocument("Test")
        const errors = validateDocument(doc)
        expect(errors.length).toBe(0)
    })

    test("validateDocument fails on null", () => {
        const errors = validateDocument(null)
        expect(errors.length).toBeGreaterThan(0)
        expect(errors[0]).toContain("null")
    })

    test("validateDocument fails on missing schemaVersion", () => {
        const doc = { meta: {}, graph: { nodes: [], connections: [] }, assets: [] }
        const errors = validateDocument(doc)
        expect(errors.some(e => e.includes("schemaVersion"))).toBe(true)
    })

    test("validateDocument fails on invalid schemaVersion format", () => {
        const doc = {
            schemaVersion: "invalid",
            meta: { name: "Test", createdAt: "", modifiedAt: "" },
            graph: { nodes: [], connections: [] },
            assets: [],
        }
        const errors = validateDocument(doc)
        expect(errors.some(e => e.includes("schemaVersion"))).toBe(true)
    })

    test("validateDocument fails on missing meta.name", () => {
        const doc = {
            schemaVersion: "1.0.0",
            meta: { createdAt: "", modifiedAt: "" },
            graph: { nodes: [], connections: [] },
            assets: [],
        }
        const errors = validateDocument(doc)
        expect(errors.some(e => e.includes("meta.name"))).toBe(true)
    })

    test("validateDocument fails on invalid graph.nodes", () => {
        const doc = {
            schemaVersion: "1.0.0",
            meta: { name: "Test", createdAt: "", modifiedAt: "" },
            graph: { nodes: "not an array", connections: [] },
            assets: [],
        }
        const errors = validateDocument(doc)
        expect(errors.some(e => e.includes("nodes"))).toBe(true)
    })
})

// Migration Tests

describe("Document Migration", () => {
    test("migrateDocument returns same document if at current version", () => {
        const doc = createNewDocument("Test")
        const migrated = migrateDocument(doc)
        expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(migrated.meta.name).toBe("Test")
    })

    test("migrateDocument throws on missing schemaVersion", () => {
        expect(() => migrateDocument({})).toThrow()
    })

    test("migrateDocument throws on newer version", () => {
        const doc = { ...createNewDocument("Test"), schemaVersion: "99.0.0" as SchemaVersion }
        expect(() => migrateDocument(doc)).toThrow()
    })

    test("a pre-2.1 shader node migrates through unchanged (the GLSL split is gone)", () => {
        // 2.0.0 -> 2.1.0 used to turn a `shader` node into a glsl node plus a
        // Renderer2D. The GLSL node was removed (docs/archive/design/sl-node-design.md
        // section 6), so the step only moves the version and the node loads
        // as an unknown type, like a `glsl` node.
        const shader = { id: "shader-A", type: "shader", x: 500, y: 200, params: { code: "vec4 r() { return vec4(1.0); }" } }
        const doc = { schemaVersion: "2.0.0" as SchemaVersion, graph: { nodes: [shader], connections: [] } }
        const migrated = migrateDocument(doc) as unknown as typeof doc
        expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(migrated.graph.nodes.length).toBe(1)
        expect(migrated.graph.nodes[0]).toEqual(shader)
    })
})

// Create New Document Tests

describe("Create New Document", () => {
    test("createNewDocument creates valid structure", () => {
        const doc = createNewDocument("My Project")

        expect(doc.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(doc.meta.name).toBe("My Project")
        expect(doc.meta.author).toBe(null)
        expect(doc.meta.createdAt).toBeTruthy()
        expect(doc.meta.modifiedAt).toBeTruthy()
        expect(doc.graph.nodes).toEqual([])
        expect(doc.graph.connections).toEqual([])
        expect(doc.assets).toEqual([])
    })

    test("createNewDocument uses default name", () => {
        const doc = createNewDocument()
        expect(doc.meta.name).toBe("Main Board")
    })

    test("createNewDocument sets timestamps", () => {
        const before = new Date().toISOString()
        const doc = createNewDocument("Test")
        const after = new Date().toISOString()

        expect(doc.meta.createdAt >= before).toBe(true)
        expect(doc.meta.createdAt <= after).toBe(true)
        expect(doc.meta.modifiedAt).toBe(doc.meta.createdAt)
    })

})

// Document I/O Tests (requires native APIs)

describeIf(hasArchive() && hasNativeFS(), "Document I/O - File Operations", () => {
    let testDir: string
    let docPath: string

    beforeEach(() => {
        const fs = getFS()
        const timestamp = Date.now()
        const random = Math.floor(Math.random() * 10000)
        testDir = fs.join(fs.tempDir, `magerie-doc-test-${timestamp}-${random}`)
        fs.mkdir(testDir)
        docPath = fs.join(testDir, "test.mage")
    })

    afterEach(async () => {
        const fs = getFS()
        if (testDir) {
            await fs.deleteRecursive(testDir)
        }
    })

    test("createDocument creates new document file", async () => {

        const result = createDocument(docPath, "Test Project")
        expect(result.ok).toBe(true)

        if (result.ok) {
            expect(result.value.document.meta.name).toBe("Test Project")
            expect(result.value.filePath).toBe(docPath)
            expect(result.value.isDirty).toBe(false)
            result.value.close()
        }

        // Verify file was created
        const fs = getFS()
        expect(await fs.exists(docPath)).toBe(true)
    })

    test("openDocument reads existing document", () => {

        // Create document first
        const createResult = createDocument(docPath, "My Document")
        expect(createResult.ok).toBe(true)
        if (createResult.ok) {
            createResult.value.close()
        }

        const openResult = openDocument(docPath)
        expect(openResult.ok).toBe(true)

        if (openResult.ok) {
            expect(openResult.value.document.meta.name).toBe("My Document")
            expect(openResult.value.document.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
            expect(openResult.value.warnings.length).toBe(0)
        }
    })

    test("openDocument returns error for non-existent file", () => {

        const fs = getFS()
        const fakePath = fs.join(testDir, "nonexistent.mage")

        const result = openDocument(fakePath)
        expect(result.ok).toBe(false)
        if (!result.ok) {
            expect(result.error.code).toBe("NOT_FOUND")
        }
    })

    test("openDocumentForEdit allows modifications", () => {

        const createResult = createDocument(docPath, "Edit Test")
        expect(createResult.ok).toBe(true)
        if (createResult.ok) {
            createResult.value.close()
        }

        const editResult = openDocumentForEdit(docPath)
        expect(editResult.ok).toBe(true)

        if (editResult.ok) {
            const handle = editResult.value
            expect(handle.isDirty).toBe(false)

            // Modify meta
            handle.updateMeta({ description: "A test document" })
            expect(handle.isDirty).toBe(true)
            expect(handle.document.meta.description).toBe("A test document")

            const saveResult = handle.save()
            expect(saveResult.ok).toBe(true)
            expect(handle.isDirty).toBe(false)

            handle.close()
        }

        // Verify changes persisted
        const reopenResult = openDocument(docPath)
        expect(reopenResult.ok).toBe(true)
        if (reopenResult.ok) {
            expect(reopenResult.value.document.meta.description).toBe("A test document")
        }
    })

    test("document handle can add and read assets", () => {

        const createResult = createDocument(docPath, "Asset Test")
        expect(createResult.ok).toBe(true)

        if (createResult.ok) {
            const handle = createResult.value

            // Write text asset (writeAssetText does both blob + registration now)
            handle.writeAssetText("test.txt", "layerData", "Hello, World!")

            // Read it back
            const content = handle.readAssetText("test.txt")
            expect(content).toBe("Hello, World!")

            const asset = handle.document.assets.find(a => a.id === "test.txt")
            expect(asset).not.toBe(undefined)
            expect(asset!.type).toBe("layerData")
            expect(asset!.hash.length).toBe(64)
            expect(asset!.size).toBe(13)

            // Save and close
            handle.save()
            handle.close()
        }
    })

    test("identical assets share storage via content addressing", () => {
        const createResult = createDocument(docPath, "CAS Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return

        const handle = createResult.value
        handle.writeAssetText("a.txt", "layerData", "shared content")
        handle.writeAssetText("b.txt", "layerData", "shared content")

        const a = handle.document.assets.find(x => x.id === "a.txt")!
        const b = handle.document.assets.find(x => x.id === "b.txt")!
        expect(a.hash).toBe(b.hash)        // identical bytes, shared blob

        handle.save()
        handle.close()
    })

    test("deleting an asset removes it and saves correctly", () => {
        const createResult = createDocument(docPath, "Delete Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return

        const handle = createResult.value
        handle.writeAssetText("keep.txt", "layerData", "keep me")
        handle.writeAssetText("drop.txt", "layerData", "drop me")
        handle.deleteAsset("drop.txt")

        expect(handle.document.assets.find(a => a.id === "drop.txt")).toBe(undefined)
        expect(handle.document.assets.find(a => a.id === "keep.txt")).not.toBe(undefined)

        handle.save()
        handle.close()

        const reopened = openDocument(docPath)
        if (reopened.ok) {
            expect(reopened.value.document.assets.find(a => a.id === "drop.txt")).toBe(undefined)
            expect(reopened.value.document.assets.find(a => a.id === "keep.txt")).not.toBe(undefined)
        }
    })

    test("document roundtrip preserves data", () => {

        // Create document with complex data
        const createResult = createDocument(docPath, "Roundtrip Test")
        expect(createResult.ok).toBe(true)

        if (createResult.ok) {
            const handle = createResult.value

            handle.updateMeta({
                author: "Test Author",
                description: "A complex document",
                tags: ["test", "roundtrip"],
            })

            handle.updateGraph({
                nodes: [
                    {
                        id: generateNodeId(),
                        type: "noise",
                        x: 100,
                        y: 200,
                        label: "Background Noise",
                        inputs: [],
                        outputs: [{ id: "out", name: "Image", type: "image" }],
                        params: {
                            type: "perlin",
                            scale: 1,
                            seed: 42,
                        },
                    },
                ],
                connections: [],
            })

            handle.save()
            handle.close()
        }

        // Reopen and verify
        const openResult = openDocument(docPath)
        expect(openResult.ok).toBe(true)

        if (openResult.ok) {
            const doc = openResult.value.document
            expect(doc.meta.name).toBe("Roundtrip Test")
            expect(doc.meta.author).toBe("Test Author")
            expect(doc.meta.description).toBe("A complex document")
            expect(doc.meta.tags).toEqual(["test", "roundtrip"])
            expect(doc.graph.nodes.length).toBe(1)
            expect(doc.graph.nodes[0].type).toBe("noise")
            expect(doc.graph.nodes[0].x).toBe(100)
            expect(doc.graph.nodes[0].y).toBe(200)
            expect((doc.graph.nodes[0].params as any).scale).toBe(1)
        }
    })

    test("binary assets round-trip byte-for-byte", () => {
        const createResult = createDocument(docPath, "Binary Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return

        // Varied bytes including nulls and high-bit values — rule out any
        // accidental text encoding in the pipeline.
        const original = new Uint8Array(256)
        for (let i = 0; i < 256; i++) original[i] = i

        createResult.value.writeAsset(
            "bytes.bin",
            "importedImage",
            original.buffer,
            "/original/source.bin",
        )
        createResult.value.save()
        createResult.value.close()

        const openResult = openDocument(docPath)
        expect(openResult.ok).toBe(true)
        if (!openResult.ok) return

        const editHandle = openDocumentForEdit(docPath)
        expect(editHandle.ok).toBe(true)
        if (!editHandle.ok) return

        const readBack = editHandle.value.readAsset("bytes.bin")
        expect(readBack).not.toBe(null)
        const readArr = new Uint8Array(readBack!)
        expect(readArr.length).toBe(256)
        for (let i = 0; i < 256; i++) expect(readArr[i]).toBe(i)

        const meta = editHandle.value.document.assets.find(a => a.id === "bytes.bin")
        expect(meta).not.toBe(undefined)
        expect(meta!.size).toBe(256)
        expect(meta!.hash.length).toBe(64)
        expect(meta!.originalPath).toBe("/original/source.bin")

        editHandle.value.close()
    })

    test("overwriting an asset GCs the old blob when refcount drops to zero", () => {
        const createResult = createDocument(docPath, "GC Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return

        const handle = createResult.value
        handle.writeAssetText("a.txt", "layerData", "original")
        const firstHash = handle.document.assets.find(a => a.id === "a.txt")!.hash

        // Overwrite the same asset id with different bytes — old blob should drop.
        handle.writeAssetText("a.txt", "layerData", "replaced")
        const secondHash = handle.document.assets.find(a => a.id === "a.txt")!.hash

        expect(firstHash).not.toBe(secondHash)
        expect(handle.document.assets.length).toBe(1)

        handle.save()
        handle.close()

        // Sanity: reopening surfaces the current content only.
        const reopened = openDocument(docPath)
        if (reopened.ok) {
            const asset = reopened.value.document.assets.find(a => a.id === "a.txt")
            expect(asset?.hash).toBe(secondHash)
        }
    })

    test("content addressing keeps storage linear in distinct content, not asset count", async () => {
        const createResult = createDocument(docPath, "Dedup Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return

        const handle = createResult.value

        // Prepare a 256 KB payload. 10 copies under different ids should dedup
        // to one on-disk blob.
        const payload = new Uint8Array(256 * 1024)
        for (let i = 0; i < payload.length; i++) payload[i] = (i * 31) & 0xff

        for (let i = 0; i < 10; i++) {
            handle.writeAsset(`dup-${i}.bin`, "importedImage", payload.buffer.slice(0))
        }
        handle.save()
        handle.close()

        const fs = getFS()
        const stat = await fs.stat(docPath)
        expect(stat.ok).toBe(true)
        if (!stat.ok) return

        // Without dedup we'd expect 10 * 256 KB = 2.5 MB of asset bytes alone,
        // plus SQLite page overhead. With CAS we expect the on-disk file to
        // stay well under 1 MB. One blob plus manifest/indexes.
        expect(stat.value.size).toBeLessThan(1_000_000)
    })

    test("unknown node types survive save/reopen with _unknownType flag", () => {
        const createResult = createDocument(docPath, "Unknown Node Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return

        const handle = createResult.value
        const unknownId = generateNodeId()
        handle.updateGraph({
            nodes: [
                {
                    // Cast to any so we can emit a node type the registry doesn't know.
                    id: unknownId,
                    type: "future-feature" as any,
                    x: 10,
                    y: 20,
                    label: "Future",
                    inputs: [{ id: "in-x", name: "X", type: "image" }],
                    outputs: [{ id: "out-x", name: "Y", type: "image" }],
                    params: { magicParam: 42 },
                } as any,
            ],
            connections: [],
        })
        handle.save()
        handle.close()

        // Registry is needed for migrateDocumentNodes to flag unknown types.
        const registry = getNodeRegistry()
        const reopened = openDocument(docPath, registry)
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return

        const node = reopened.value.document.graph.nodes.find(n => n.id === unknownId) as any
        expect(node).not.toBe(undefined)
        expect(node.type).toBe("future-feature")
        expect(node._unknownType).toBe(true)
        expect(node.params.magicParam).toBe(42)
    })

    // copyAssetBlobs — used by handleNewDocument (template → draft) and a
    // potential future refactor of wrapDocumentAsSubgraph. Without this the
    // new draft's BlobStore is empty and graph references resolve to null
    // on first execute (#81).

    test("copyAssetBlobs transfers every asset from source to dest", () => {
        // Build a source document with two distinct assets.
        const sourceCreate = createDocument(docPath, "Source")
        expect(sourceCreate.ok).toBe(true)
        if (!sourceCreate.ok) return
        const source = sourceCreate.value

        const canvasBytes = new Uint8Array([1, 2, 3, 4, 5]).buffer
        const importBytes = new Uint8Array([9, 8, 7]).buffer
        source.writeAsset("canvas-node-aaa.png", "canvasData", canvasBytes)
        source.writeAsset("import-bbb.png", "importedImage", importBytes, "/some/origin/foo.png")
        source.save()

        // Independent destination handle.
        const fs = getFS()
        const destPath = fs.join(testDir, "dest.mage")
        const destCreate = createDocument(destPath, "Dest")
        expect(destCreate.ok).toBe(true)
        if (!destCreate.ok) {
            source.close()
            return
        }
        const dest = destCreate.value

        const result = copyAssetBlobs(source, dest)
        expect(result.count).toBe(2)
        expect(result.warnings).toEqual([])

        // Both blobs are now in dest with the original ids and bytes.
        expect(dest.hasAsset("canvas-node-aaa.png")).toBe(true)
        expect(dest.hasAsset("import-bbb.png")).toBe(true)
        const canvasOut = dest.readAsset("canvas-node-aaa.png")
        const importOut = dest.readAsset("import-bbb.png")
        expect(canvasOut).not.toBe(null)
        expect(importOut).not.toBe(null)
        if (canvasOut) {
            expect(Array.from(new Uint8Array(canvasOut))).toEqual([1, 2, 3, 4, 5])
        }
        if (importOut) {
            expect(Array.from(new Uint8Array(importOut))).toEqual([9, 8, 7])
        }

        // originalPath survives the copy for assets that had one.
        const importMeta = dest.document.assets.find(a => a.id === "import-bbb.png")
        expect(importMeta?.originalPath).toBe("/some/origin/foo.png")

        source.close()
        dest.close()
    })

    // #105: deleting blobs must reclaim disk space.
    //
    // BlobStore::Create() now sets `PRAGMA auto_vacuum = INCREMENTAL` and
    // every Commit() runs `PRAGMA incremental_vacuum`, so a delete + save
    // returns the freed pages to the OS instead of leaving them as dead
    // weight inside the file. Compact() runs a full VACUUM as the heavy
    // explicit reclaim path.

    test("gcOrphanAssets + save shrinks the file when the graph drops a node (#105)", async () => {
        // The user-visible scenario: 1 MB image in graph, save (file ~1 MB).
        // Delete the Image node. Application save flow now calls
        // gcOrphanAssets() before save(), which DeleteAssets the orphaned
        // blob; incremental_vacuum on the same commit returns the freelist
        // pages to the OS. File shrinks back to a few KB.
        const fs = getFS()
        const createResult = createDocument(docPath, "GC On Save Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const handle = createResult.value

        const big = new Uint8Array(1024 * 1024)
        for (let i = 0; i < big.length; i++) big[i] = (i * 41) & 0xff
        handle.writeAsset("import-aaa.png", "importedImage", big.buffer)

        const imgId = generateNodeId()
        handle.updateGraph({
            nodes: [
                {
                    id: imgId,
                    type: "image" as const,
                    x: 0, y: 0, label: "Pinned",
                    inputs: [{ id: "in-image", name: "Image", type: "image" as const }],
                    outputs: [{ id: "out-image", name: "Image", type: "image" as const }],
                    params: { assetRef: "assets/import-aaa.png", canvasWidth: 64, canvasHeight: 64 },
                } as any,
            ],
            connections: [],
        })
        handle.gcOrphanAssets()
        handle.save()
        handle.close()

        const sizeWithImage = await fs.stat(docPath)
        expect(sizeWithImage.ok).toBe(true)
        if (!sizeWithImage.ok) return
        expect(sizeWithImage.value.size).toBeGreaterThan(900_000)

        const editResult = openDocumentForEdit(docPath)
        expect(editResult.ok).toBe(true)
        if (!editResult.ok) return
        editResult.value.updateGraph({ nodes: [], connections: [] })
        const removed = editResult.value.gcOrphanAssets()
        expect(removed).toEqual(["import-aaa.png"])
        editResult.value.save()
        editResult.value.close()

        const sizeAfterDeleteNode = await fs.stat(docPath)
        expect(sizeAfterDeleteNode.ok).toBe(true)
        if (!sizeAfterDeleteNode.ok) return
        expect(sizeAfterDeleteNode.value.size).toBeLessThan(sizeWithImage.value.size / 5)
    })

    test("gcOrphanAssets keeps canvasData assets owned by live Image nodes", () => {
        // canvasData assets aren't referenced from any param —
        // restoreCanvasData picks them up by `canvas-<nodeId>.png` naming.
        // The sweep has to honour that convention or it'd nuke paint
        // state every time the application calls gcOrphanAssets().
        const createResult = createDocument(docPath, "Canvas GC Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const handle = createResult.value

        const imgId = "node-paint-1"
        handle.updateGraph({
            nodes: [
                {
                    id: imgId,
                    type: "image" as const,
                    x: 0, y: 0, label: "Paint Surface",
                    inputs: [{ id: "in-image", name: "Image", type: "image" as const }],
                    outputs: [{ id: "out-image", name: "Image", type: "image" as const }],
                    params: { assetRef: "", canvasWidth: 64, canvasHeight: 64 },
                } as any,
            ],
            connections: [],
        })
        handle.writeAsset(`canvas-${imgId}.png`, "canvasData", new Uint8Array([1, 2, 3]).buffer)
        handle.writeAsset(`canvas-${imgId}-layer-x.png`, "canvasData", new Uint8Array([4, 5, 6]).buffer)
        handle.writeAsset("canvas-stale-node.png", "canvasData", new Uint8Array([9, 9, 9]).buffer)

        const removed = handle.gcOrphanAssets()
        expect(removed).toEqual(["canvas-stale-node.png"])
        expect(handle.hasAsset(`canvas-${imgId}.png`)).toBe(true)
        expect(handle.hasAsset(`canvas-${imgId}-layer-x.png`)).toBe(true)
        expect(handle.hasAsset("canvas-stale-node.png")).toBe(false)

        handle.close()
    })

    test("save flow ordering: bake-then-gc preserves freshly-baked canvas assets", () => {
        // The `saveToPath` flow orders bakePaintedTextures BEFORE
        // gcOrphanAssets. If anyone reorders these (gc-before-bake), the
        // freshly-baked `canvas-<nodeId>.png` is invisible to the GC walk
        // (it isn't yet in `_document.assets`), and the *previous* bake's
        // canvas — if its node id stayed the same — is in the asset list
        // but not yet referenced by the next bake step that would have
        // been pinned via the canvas-<nodeId> heuristic. We replay this
        // shape: the canvas asset arrives AFTER gcOrphanAssets and must
        // survive the next save.
        //
        // Concretely:
        //  1. node "img" exists in graph.
        //  2. write canvas-img.png BEFORE gc → gc walks graph, sees node
        //     "img", canvas asset is recognised by node-id ownership,
        //     survives.
        //  3. save commits.
        //
        // Inverse (regression bait): if we GC'd before writing the canvas,
        // the canvas would land post-gc and stay (no second gc), but on
        // the *next* save with the same node still alive, gc still pins
        // it via node id. The dangerous case is if node id ever changed
        // between bakes — the orphan would survive multiple saves before
        // gc on a later save catches it. The current test exercises the
        // happy path so a refactor that breaks "canvas pinning by node
        // id" is loud.
        const createResult = createDocument(docPath, "Save Order Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const handle = createResult.value

        const imgId = "node-paint-bake"
        handle.updateGraph({
            nodes: [
                {
                    id: imgId,
                    type: "image" as const,
                    x: 0, y: 0, label: "Paint Surface",
                    inputs: [{ id: "in-image", name: "Image", type: "image" as const }],
                    outputs: [{ id: "out-image", name: "Image", type: "image" as const }],
                    params: { assetRef: "", canvasWidth: 64, canvasHeight: 64 },
                } as any,
            ],
            connections: [],
        })

        // Production order: bake (writeAsset) THEN gc THEN save. Verify
        // the just-written canvas asset is in `_document.assets` BEFORE
        // gc runs, so the canvas-<nodeId> heuristic finds it.
        handle.writeAsset(`canvas-${imgId}.png`, "canvasData", new Uint8Array([1, 2, 3]).buffer)
        expect(handle.document.assets.find(a => a.id === `canvas-${imgId}.png`)).not.toBe(undefined)

        const removed = handle.gcOrphanAssets()
        expect(removed).toEqual([])
        expect(handle.hasAsset(`canvas-${imgId}.png`)).toBe(true)

        const saveResult = handle.save()
        expect(saveResult.ok).toBe(true)
        handle.close()

        // Roundtrip: the canvas asset should still be there when reopened.
        const reopened = openDocument(docPath)
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        expect(reopened.value.document.assets.some(a => a.id === `canvas-${imgId}.png`)).toBe(true)
    })

    test("gcOrphanAssets is a no-op on a read-only handle", () => {
        // Build a doc with one orphan asset, save, close, reopen read-only.
        // gcOrphanAssets should bail without touching the BlobStore — the
        // store's mutator methods would have rejected the call anyway, but
        // the JS guard is what prevents the in-memory `_document.assets`
        // from drifting and hides the read-only contract.
        const createResult = createDocument(docPath, "RO GC Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        createResult.value.writeAsset("orphan.bin", "importedImage", new Uint8Array([1, 2, 3]).buffer)
        createResult.value.save()
        createResult.value.close()

        const ro = openDocumentReadOnly(docPath)
        expect(ro.ok).toBe(true)
        if (!ro.ok) return
        const before = ro.value.document.assets.length
        const removed = ro.value.gcOrphanAssets()
        expect(removed).toEqual([])
        expect(ro.value.document.assets.length).toBe(before)
        expect(ro.value.isDirty).toBe(false)
        ro.value.close()
    })

    test("compact() returns false on a read-only handle", () => {
        const createResult = createDocument(docPath, "RO Compact Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        createResult.value.save()
        createResult.value.close()

        const ro = openDocumentReadOnly(docPath)
        expect(ro.ok).toBe(true)
        if (!ro.ok) return
        expect(ro.value.compact()).toBe(false)
        ro.value.close()
    })

    test("gcOrphanAssets walks subgraph sidecars", () => {
        const createResult = createDocument(docPath, "Subgraph GC Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const handle = createResult.value

        handle.writeAsset("import-sub.png", "importedImage", new Uint8Array([1, 2, 3]).buffer)
        handle.writeAsset("import-orphan.png", "importedImage", new Uint8Array([4, 5, 6]).buffer)
        handle.updateGraph({
            nodes: [
                {
                    id: "outer",
                    type: "subgraph" as any,
                    x: 0, y: 0, label: "Outer",
                    inputs: [],
                    outputs: [],
                    params: {},
                    subgraph: {
                        nodes: [
                            {
                                id: "inner",
                                type: "image" as const,
                                x: 0, y: 0, label: "Inner",
                                inputs: [{ id: "in-image", name: "Image", type: "image" as const }],
                                outputs: [{ id: "out-image", name: "Image", type: "image" as const }],
                                params: { assetRef: "assets/import-sub.png" },
                            },
                        ],
                        connections: [],
                    },
                } as any,
            ],
            connections: [],
        })

        const removed = handle.gcOrphanAssets()
        expect(removed).toEqual(["import-orphan.png"])
        expect(handle.hasAsset("import-sub.png")).toBe(true)
        expect(handle.hasAsset("import-orphan.png")).toBe(false)
        handle.close()
    })

    test("gcOrphanAssets keeps a brush slot's embedded assetRef in the Main Board bar (#256)", () => {
        // An Action Bar brush slot can carry a doc-embedded assetRef that
        // nothing in the graph references. The Main Board's bar lives in the
        // workspace, so the sweep has to walk it or the blob gets collected.
        const createResult = createDocument(docPath, "Action Bar GC Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const handle = createResult.value

        handle.writeAsset("brush-embedded.png", "importedImage", new Uint8Array([1, 2, 3]).buffer)
        handle.writeAsset("orphan.png", "importedImage", new Uint8Array([4, 5, 6]).buffer)
        handle.updateGraph({ nodes: [], connections: [] })
        handle.updateWorkspace({
            actionBar: {
                slots: [
                    { kind: "brush", assetRef: { kind: "embedded", id: "brush-embedded.png" } },
                ],
            },
        })

        const removed = handle.gcOrphanAssets()
        expect(removed).toEqual(["orphan.png"])
        expect(handle.hasAsset("brush-embedded.png")).toBe(true)
        expect(handle.hasAsset("orphan.png")).toBe(false)
        handle.close()
    })

    test("gcOrphanAssets keeps a brush slot's embedded assetRef in a subgraph bar (#256)", () => {
        // Same rule, one level down: each subgraph carries its own Action Bar
        // in its sidecar, which the recursive walk must sweep too.
        const createResult = createDocument(docPath, "Subgraph Action Bar GC Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const handle = createResult.value

        handle.writeAsset("sub-brush.png", "importedImage", new Uint8Array([1, 2, 3]).buffer)
        handle.writeAsset("orphan.png", "importedImage", new Uint8Array([4, 5, 6]).buffer)
        handle.updateGraph({
            nodes: [
                {
                    id: "outer",
                    type: "subgraph" as any,
                    x: 0, y: 0, label: "Outer",
                    inputs: [], outputs: [], params: {},
                    subgraph: {
                        nodes: [],
                        connections: [],
                        actionBar: {
                            slots: [
                                { kind: "brush", assetRef: { kind: "embedded", id: "sub-brush.png" } },
                            ],
                        },
                    },
                } as any,
            ],
            connections: [],
        })

        const removed = handle.gcOrphanAssets()
        expect(removed).toEqual(["orphan.png"])
        expect(handle.hasAsset("sub-brush.png")).toBe(true)
        expect(handle.hasAsset("orphan.png")).toBe(false)
        handle.close()
    })

    test("gcOrphanAssets ignores brush slots that pin no document blob (#256)", () => {
        // A presetId-only slot (builtin / node:* preset) and a non-embedded
        // assetRef (a MAL library brush) reference nothing in THIS document's
        // BlobStore, so an unreferenced asset is still collected — the bar
        // sweep must not spuriously pin a presetId string or an external ref.
        const createResult = createDocument(docPath, "Action Bar GC Negative Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const handle = createResult.value

        handle.writeAsset("orphan.png", "importedImage", new Uint8Array([7, 8, 9]).buffer)
        handle.updateGraph({ nodes: [], connections: [] })
        handle.updateWorkspace({
            actionBar: {
                slots: [
                    { kind: "brush", presetId: "builtin:ink" },
                    { kind: "brush", assetRef: { kind: "mal", id: "brush.charcoal.v1" } },
                ],
            },
        })

        const removed = handle.gcOrphanAssets()
        expect(removed).toEqual(["orphan.png"])
        expect(handle.hasAsset("orphan.png")).toBe(false)
        handle.close()
    })

    test("auto-vacuum: deleting a large asset shrinks the file on save (#105)", async () => {
        const fs = getFS()
        const createResult = createDocument(docPath, "Vacuum Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const handle = createResult.value

        // ~1 MB payload — well above any baseline page-allocation noise so
        // the size deltas are obvious.
        const big = new Uint8Array(1024 * 1024)
        for (let i = 0; i < big.length; i++) big[i] = (i * 37) & 0xff
        handle.writeAsset("blob.bin", "importedImage", big.buffer)
        handle.save()
        handle.close()

        const afterWrite = await fs.stat(docPath)
        expect(afterWrite.ok).toBe(true)
        if (!afterWrite.ok) return
        const sizeAfterWrite = afterWrite.value.size
        expect(sizeAfterWrite).toBeGreaterThan(900_000)

        // Reopen, delete, save, close. With auto_vacuum=INCREMENTAL the
        // pages should be returned to the OS at commit time.
        const editResult = openDocumentForEdit(docPath)
        expect(editResult.ok).toBe(true)
        if (!editResult.ok) return
        editResult.value.deleteAsset("blob.bin")
        editResult.value.save()
        editResult.value.close()

        const afterDelete = await fs.stat(docPath)
        expect(afterDelete.ok).toBe(true)
        if (!afterDelete.ok) return
        // 1 MB blob is gone. File should be a small fraction of what it
        // was. Allow generous slack for SQLite overhead and rollback-journal
        // residue, but the drop should still be at least ~5x.
        expect(afterDelete.value.size).toBeLessThan(sizeAfterWrite / 5)
    })

    test("repeated churning saves do not grow the file (#105 re-encode bloat)", async () => {
        // Regression for the .mage bloat: on save the app re-bakes every
        // painted canvas to a fresh PNG, so an unchanged-looking edit rewrites
        // each `canvasData` blob under a NEW content hash. If the replaced
        // blob's freed pages aren't reclaimed at commit, the file grows by the
        // canvas payload on EVERY save (a Graphite tweak grew library.mage
        // 37MB -> 64MB). This drives that exact pattern and asserts the file
        // stays flat across many churning saves.
        const fs = getFS()
        const createResult = createDocument(docPath, "Churn Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return

        const makeBlob = (seed: number) => {
            const b = new Uint8Array(1024 * 1024)
            for (let i = 0; i < b.length; i++) b[i] = (i * seed + seed) & 0xff
            return b.buffer
        }

        const handle = createResult.value
        handle.writeAsset("canvas-x.png", "canvasData", makeBlob(1))
        handle.save()
        handle.close()

        const baseline = await fs.stat(docPath)
        expect(baseline.ok).toBe(true)
        if (!baseline.ok) return
        const sizeBaseline = baseline.value.size

        // Overwrite the same asset id with fresh (different-hash) bytes across
        // many open/save cycles — the per-save re-encode churn. Each overwrite
        // must free its predecessor (WriteAsset's FK-safe delete order), so the
        // file stays ~flat instead of growing ~1 MB per save.
        for (let n = 2; n <= 8; n++) {
            const edit = openDocumentForEdit(docPath)
            expect(edit.ok).toBe(true)
            if (!edit.ok) return
            edit.value.writeAsset("canvas-x.png", "canvasData", makeBlob(n))
            edit.value.save()
            edit.value.close()
        }

        const afterChurn = await fs.stat(docPath)
        expect(afterChurn.ok).toBe(true)
        if (!afterChurn.ok) return
        // 7 churning saves of a 1 MB blob must not accumulate ~7 MB of dead
        // blobs. Generous 2x slack for SQLite overhead; the bug grew it
        // linearly with the save count (~7.8x before the fix).
        expect(afterChurn.value.size).toBeLessThan(sizeBaseline * 2)
    })

    test("compact() succeeds and does not grow an already-vacuumed file", async () => {
        const fs = getFS()
        const createResult = createDocument(docPath, "Compact Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const handle = createResult.value

        const big = new Uint8Array(1024 * 1024)
        for (let i = 0; i < big.length; i++) big[i] = (i * 53) & 0xff
        handle.writeAsset("blob.bin", "importedImage", big.buffer)
        handle.save()
        handle.deleteAsset("blob.bin")
        handle.save()
        handle.close()

        // Stat AFTER close so any rollback journal has been unlinked and
        // the main file size reflects reality. With auto-vacuum, this
        // should be a few KB at most.
        const before = await fs.stat(docPath)
        expect(before.ok).toBe(true)
        if (!before.ok) return
        const sizeBefore = before.value.size

        // Reopen, compact, close. compact() rebuilds the file via VACUUM —
        // expensive but should never grow it (allow 1 page of slack for
        // any header diff).
        const editResult = openDocumentForEdit(docPath)
        expect(editResult.ok).toBe(true)
        if (!editResult.ok) return
        expect(editResult.value.compact()).toBe(true)
        editResult.value.close()

        const after = await fs.stat(docPath)
        expect(after.ok).toBe(true)
        if (!after.ok) return
        expect(after.value.size).toBeLessThanOrEqual(sizeBefore + 4096)
    })

    test("compact() reclaims space when called on a bloated file", async () => {
        // Stand up a doc with 1 MB of asset, then delete the asset *without
        // saving* the deletion — this leaves the dead pages on the freelist
        // but doesn't trigger the per-commit incremental_vacuum. compact()
        // is the only path that recovers the space.
        //
        // Note: we use a write-heavy sequence to make the bloat obvious;
        // the legacy-upgrade scenario (auto_vacuum=NONE files in the wild)
        // is harder to set up from JS but exercises the same VACUUM path.
        const fs = getFS()
        const createResult = createDocument(docPath, "Compact Bloat Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const handle = createResult.value

        const big = new Uint8Array(1024 * 1024)
        for (let i = 0; i < big.length; i++) big[i] = (i * 71) & 0xff
        handle.writeAsset("blob.bin", "importedImage", big.buffer)
        handle.save()
        handle.close()

        const bloatedStat = await fs.stat(docPath)
        expect(bloatedStat.ok).toBe(true)
        if (!bloatedStat.ok) return
        expect(bloatedStat.value.size).toBeGreaterThan(900_000)

        // Reopen, delete asset, then run compact() WITHOUT a save in
        // between. DeleteAsset moves blob pages to the freelist, compact's
        // VACUUM rewrites the file omitting them.
        const editResult = openDocumentForEdit(docPath)
        expect(editResult.ok).toBe(true)
        if (!editResult.ok) return
        editResult.value.deleteAsset("blob.bin")
        expect(editResult.value.compact()).toBe(true)
        editResult.value.close()

        const compactedStat = await fs.stat(docPath)
        expect(compactedStat.ok).toBe(true)
        if (!compactedStat.ok) return
        // A 1 MB delete should drop the file at least 5x.
        expect(compactedStat.value.size).toBeLessThan(bloatedStat.value.size / 5)
    })

    test("compact() refuses to run inside an open transaction", () => {
        const createResult = createDocument(docPath, "Compact In Tx Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const handle = createResult.value

        // Reach through to the underlying store handle to simulate the
        // bad state. DocumentHandle.compact() guards against this and
        // returns false rather than corrupting the in-flight transaction.
        const store = (handle as any)._store as { begin: () => boolean; rollback: () => boolean }
        expect(store.begin()).toBe(true)
        expect(handle.compact()).toBe(false)
        expect(store.rollback()).toBe(true)
        handle.close()
    })

    test("copyAssetBlobs is a no-op when source has no assets", () => {
        const sourceCreate = createDocument(docPath, "EmptySource")
        expect(sourceCreate.ok).toBe(true)
        if (!sourceCreate.ok) return
        const source = sourceCreate.value
        source.save()

        const fs = getFS()
        const destPath = fs.join(testDir, "empty-dest.mage")
        const destCreate = createDocument(destPath, "EmptyDest")
        expect(destCreate.ok).toBe(true)
        if (!destCreate.ok) {
            source.close()
            return
        }
        const dest = destCreate.value

        const result = copyAssetBlobs(source, dest)
        expect(result.count).toBe(0)
        expect(result.warnings).toEqual([])

        source.close()
        dest.close()
    })
})
