// User Library Tests
//
// User Library is a folder of `.mage` files. Each file becomes its own
// read-only library on app boot, identified by its filename stem
// (`libId`). Curation is by file management; there is no in-app
// `addAsset` surface. These tests exercise:
//
//   1. Loader: scans the folder, surfaces one registry per `.mage`,
//      derives libIds correctly, skips bad files without crashing.
//   2. Singleton: array semantics, libId lookup, dir override, skip-
//      path (so opening a library file as a doc only suppresses
//      itself).
//   3. Path detection: `isUserLibraryPath` / `LIBRARY_PATH_PATTERNS`
//      match any `.mage` directly inside the folder.
//   4. Routing: `resolveLibraryRef({kind:"userLib",libId,id})` finds
//      the right registry; mismatched libIds resolve to null.
//
// Note: User Library brushes are NOT surfaced in the paint brush picker
// (only MAL + in-doc exported brushes are). Library brushes reach a doc
// by dragging them in from the Library panel.

import { describeIf, test, expect, beforeEach, afterEach } from "./framework"
import {
    hasArchive,
    createDocument,
    openDocumentReadOnly,
    type DocumentGraph,
    type AnyDocumentNode,
} from "../src/document"
import { hasNativeFS, getFS } from "../src/fs"
import { getNodeRegistry } from "../src/nodes"
import {
    loadUserLibraries,
    buildUserLibraryRegistry,
    getUserLibrarySingletons,
    getUserLibrarySingletonByLibId,
    resetUserLibrarySingletons,
    setUserLibraryDirOverride,
    setUserLibrarySkipPath,
    deriveLibIdFromPath,
    isUserLibraryPath,
} from "../src/user-library"
import { resolveLibraryRef, detectLibraryFromPath } from "../src/library"
import { createGraphNode } from "../src/node-graph"
import type { GraphNode } from "../src/graph-model"

interface FixtureDir {
    dir: string
}

function makeFixtureDir(suffix: string): FixtureDir {
    const fs = getFS()
    const t = `${Date.now()}-${Math.floor(Math.random() * 10000)}-${suffix}`
    const dir = fs.join(fs.tempDir, `magerie-userLib-${t}`)
    fs.mkdir(dir)
    return { dir }
}

async function cleanupFixture(fixture: FixtureDir): Promise<void> {
    const fs = getFS()
    await fs.deleteRecursive(fixture.dir)
}

function makeBrushNode(label: string): GraphNode {
    const node = createGraphNode({ type: "brush", x: 0, y: 0, label })
    node.exported = true
    return node
}

function writeLibraryFile(dir: string, filename: string, brushes: GraphNode[]): string {
    const fs = getFS()
    const path = fs.join(dir, filename)
    const created = createDocument(path, filename.replace(/\.mage$/, ""))
    if (!created.ok) throw new Error(`createDocument failed: ${created.error.message}`)
    const handle = created.value
    const graph: DocumentGraph = {
        nodes: brushes.map(b => ({
            id: b.id,
            type: b.type,
            x: b.x,
            y: b.y,
            label: b.label,
            inputs: b.inputs,
            outputs: b.outputs,
            params: b.params ?? {},
            exported: true,
        }) as unknown as AnyDocumentNode),
        connections: [],
    }
    handle.updateGraph(graph)
    handle.save()
    handle.close()
    return path
}

describeIf(hasNativeFS(), "User Library — Path helpers", () => {
    test("isUserLibraryPath matches `.mage` directly inside the folder", () => {
        expect(isUserLibraryPath("/Users/x/.magerie/user-library/oil.mage")).toBe(true)
        expect(isUserLibraryPath("C:\\Users\\x\\.magerie\\user-library\\oil.mage")).toBe(true)
    })

    test("isUserLibraryPath rejects siblings, subdirs, and non-.mage files", () => {
        expect(isUserLibraryPath("/Users/x/.magerie/user-library/oil.txt")).toBe(false)
        expect(isUserLibraryPath("/Users/x/.magerie/user-library/sub/oil.mage")).toBe(false)
        expect(isUserLibraryPath("/Users/x/.magerie/other/oil.mage")).toBe(false)
    })

    test("deriveLibIdFromPath strips the directory + extension", () => {
        expect(deriveLibIdFromPath("/Users/x/.magerie/user-library/oil-paints.mage")).toBe("oil-paints")
        expect(deriveLibIdFromPath("C:\\foo\\bar\\my-set.mage")).toBe("my-set")
        expect(deriveLibIdFromPath("/no/extension")).toBe(null)
    })
})

describeIf(hasArchive() && hasNativeFS(), "User Library — Loader", () => {
    let fixture: FixtureDir
    beforeEach(() => { fixture = makeFixtureDir("loader") })
    afterEach(async () => { await cleanupFixture(fixture) })

    test("loadUserLibraries returns empty when the folder is empty", () => {
        const result = loadUserLibraries({ dir: fixture.dir })
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(result.registries.length).toBe(0)
        expect(result.skipped.length).toBe(0)
    })

    test("loadUserLibraries returns empty when the folder is missing (no error)", () => {
        const fs = getFS()
        const path = fs.join(fixture.dir, "does-not-exist")
        const result = loadUserLibraries({ dir: path })
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(result.registries.length).toBe(0)
    })

    test("loadUserLibraries opens every .mage in the folder, deriving libIds from filenames", () => {
        writeLibraryFile(fixture.dir, "oil-paints.mage", [makeBrushNode("Linseed")])
        writeLibraryFile(fixture.dir, "grunge.mage", [makeBrushNode("Splatter")])

        const result = loadUserLibraries({ dir: fixture.dir })
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(result.registries.length).toBe(2)

        const libIds = result.registries.map(r => r.libId).sort()
        expect(libIds).toEqual(["grunge", "oil-paints"])

        for (const reg of result.registries) reg.close()
    })

    test("loadUserLibraries ignores non-.mage files and subdirectories", () => {
        const fs = getFS()
        writeLibraryFile(fixture.dir, "real.mage", [])
        fs.writeFile(fs.join(fixture.dir, "readme.txt"), "")
        fs.mkdir(fs.join(fixture.dir, "subdir"))

        const result = loadUserLibraries({ dir: fixture.dir })
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(result.registries.length).toBe(1)
        expect(result.registries[0].libId).toBe("real")

        result.registries[0].close()
    })

    test("loadUserLibraries skips a `.mage` matching skipPath but loads the rest", () => {
        const editing = writeLibraryFile(fixture.dir, "editing.mage", [])
        writeLibraryFile(fixture.dir, "other.mage", [])

        const result = loadUserLibraries({ dir: fixture.dir, skipPath: editing })
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(result.registries.length).toBe(1)
        expect(result.registries[0].libId).toBe("other")

        for (const reg of result.registries) reg.close()
    })
})

describeIf(hasArchive() && hasNativeFS(), "User Library — Singleton + resolveLibraryRef", () => {
    let fixture: FixtureDir
    beforeEach(() => {
        fixture = makeFixtureDir("singleton")
        setUserLibraryDirOverride(fixture.dir)
        resetUserLibrarySingletons()
    })
    afterEach(async () => {
        resetUserLibrarySingletons()
        setUserLibraryDirOverride(null)
        setUserLibrarySkipPath(null)
        await cleanupFixture(fixture)
    })

    test("singleton honors the dir override", () => {
        writeLibraryFile(fixture.dir, "alpha.mage", [makeBrushNode("A")])
        writeLibraryFile(fixture.dir, "beta.mage", [makeBrushNode("B")])

        const regs = getUserLibrarySingletons()
        expect(regs.length).toBe(2)
        const ids = regs.map(r => r.libId).sort()
        expect(ids).toEqual(["alpha", "beta"])
    })

    test("getUserLibrarySingletonByLibId looks up by libId", () => {
        writeLibraryFile(fixture.dir, "alpha.mage", [])
        writeLibraryFile(fixture.dir, "beta.mage", [])
        getUserLibrarySingletons()

        const alpha = getUserLibrarySingletonByLibId("alpha")
        expect(alpha?.libId).toBe("alpha")
        const missing = getUserLibrarySingletonByLibId("nope")
        expect(missing).toBe(null)
    })

    test("resolveLibraryRef routes a userLib AssetRef to the right library by libId", () => {
        const alphaBrush = makeBrushNode("AlphaBrush")
        writeLibraryFile(fixture.dir, "alpha.mage", [alphaBrush])
        writeLibraryFile(fixture.dir, "beta.mage", [makeBrushNode("BetaBrush")])
        getUserLibrarySingletons()

        const resolved = resolveLibraryRef({
            kind: "userLib",
            libId: "alpha",
            id: alphaBrush.id,
        })
        expect(resolved).not.toBe(null)
        expect(resolved?.getNode(alphaBrush.id)?.label).toBe("AlphaBrush")
    })

    test("resolveLibraryRef returns null when libId doesn't match any loaded library", () => {
        writeLibraryFile(fixture.dir, "alpha.mage", [])
        getUserLibrarySingletons()

        const resolved = resolveLibraryRef({
            kind: "userLib",
            libId: "ghost",
            id: "any-id",
        })
        expect(resolved).toBe(null)
    })

    test("missing User Library folder is graceful — empty list, null lookups", () => {
        resetUserLibrarySingletons()
        const fs = getFS()
        setUserLibraryDirOverride(fs.join(fixture.dir, "no-such-folder"))

        const regs = getUserLibrarySingletons()
        expect(regs.length).toBe(0)

        const resolved = resolveLibraryRef({
            kind: "userLib",
            libId: "anything",
            id: "any-id",
        })
        expect(resolved).toBe(null)
    })

    test("skipPath suppresses one library while the others load", () => {
        const editing = writeLibraryFile(fixture.dir, "editing.mage", [])
        writeLibraryFile(fixture.dir, "other.mage", [])
        resetUserLibrarySingletons()
        setUserLibrarySkipPath(editing)

        const regs = getUserLibrarySingletons()
        expect(regs.length).toBe(1)
        expect(regs[0].libId).toBe("other")
    })
})

describeIf(hasNativeFS(), "User Library — Library path patterns", () => {
    test("detectLibraryFromPath identifies userLib files in the folder", () => {
        const home = "/Users/x/.magerie/user-library"
        expect(detectLibraryFromPath(`${home}/oil.mage`)).toBe("userLib")
        expect(detectLibraryFromPath(`${home}/sub/oil.mage`)).toBe(null)
        expect(detectLibraryFromPath("/some/other/oil.mage")).toBe(null)
    })

})

describeIf(hasArchive() && hasNativeFS(), "User Library — Read-only / no sidecars", () => {
    let fixture: FixtureDir
    beforeEach(() => { fixture = makeFixtureDir("readonly") })
    afterEach(async () => { await cleanupFixture(fixture) })

    test("loadUserLibraries opens via the immutable path — no -wal / -shm sidecars created", async () => {
        const fs = getFS()
        writeLibraryFile(fixture.dir, "lib1.mage", [makeBrushNode("R1")])
        writeLibraryFile(fixture.dir, "lib2.mage", [makeBrushNode("R2")])

        // Cleanup any stale -wal / -shm leftover from the writer's
        // close-phase. Some SQLite builds leave them until the next
        // open; we only want to assert on the read-only post-state.
        for (const filename of ["lib1.mage", "lib2.mage"]) {
            for (const suffix of ["-wal", "-shm"]) {
                const p = fs.join(fixture.dir, `${filename}${suffix}`)
                if (await fs.exists(p)) await fs.delete(p)
            }
        }

        const result = loadUserLibraries({ dir: fixture.dir })
        if (!result.ok) throw new Error(result.error)
        expect(result.registries.length).toBe(2)

        // While the registries are open, no sidecars should exist —
        // the read-only / immutable open path doesn't create them.
        for (const filename of ["lib1.mage", "lib2.mage"]) {
            const main = fs.join(fixture.dir, filename)
            const wal = `${main}-wal`
            const shm = `${main}-shm`
            expect(await fs.exists(main)).toBe(true)
            expect(await fs.exists(wal)).toBe(false)
            expect(await fs.exists(shm)).toBe(false)
        }

        for (const reg of result.registries) reg.close()
    })

    test("read-only handle rejects writes — writeAsset / save fail, hasAsset stays false", () => {
        const fs = getFS()
        const path = fs.join(fixture.dir, "ro.mage")
        const created = createDocument(path, "RO fixture")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()

        const opened = openDocumentReadOnly(path, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        const handle = opened.value

        expect(handle.readOnly).toBe(true)

        const data = new Uint8Array([1, 2, 3, 4]).buffer
        handle.writeAsset("rejected.bin", "thumbnail", data)
        expect(handle.hasAsset("rejected.bin")).toBe(false)

        handle.updateGraph({ nodes: [], connections: [] })
        const saveResult = handle.save()
        expect(saveResult.ok).toBe(false)

        handle.close()
    })

    test("read-only handle still services every read-path method", () => {
        const fs = getFS()
        const path = fs.join(fixture.dir, "reads.mage")
        const brush = makeBrushNode("ReadCheck")

        // Build the file fresh so the brush is a known top-level
        // exported asset; close it so our open is a clean read.
        const created = createDocument(path, "Reads fixture")
        if (!created.ok) throw new Error(created.error.message)
        const writer = created.value
        const blob = new Uint8Array([0xCA, 0xFE]).buffer
        writer.writeAsset("blob-1.png", "thumbnail", blob)
        writer.updateGraph({
            nodes: [{
                id: brush.id,
                type: brush.type,
                x: brush.x,
                y: brush.y,
                label: brush.label,
                inputs: brush.inputs,
                outputs: brush.outputs,
                params: brush.params ?? {},
                exported: true,
            } as unknown as AnyDocumentNode],
            connections: [],
        })
        writer.save()
        writer.close()

        const result = loadUserLibraries({ dir: fixture.dir })
        if (!result.ok) throw new Error(result.error)
        const reg = result.registries.find(r => r.libId === "reads")
        expect(reg).toBeTruthy()
        if (!reg) return

        // Reads via the read-only registry must work end-to-end.
        expect(reg.list().length).toBe(1)
        expect(reg.getNode(brush.id)?.label).toBe("ReadCheck")
        expect(reg.getAllNodes().length).toBe(1)
        expect(reg.getAllConnections().length).toBe(0)
        expect(reg.getAllBrushes().length).toBe(1)
        expect(reg.has(brush.id)).toBe(true)
        const bytes = reg.readBlob("blob-1.png")
        expect(bytes).not.toBe(null)
        if (bytes) expect(bytes.byteLength).toBe(2)

        for (const r of result.registries) r.close()
    })
})

describeIf(hasArchive() && hasNativeFS(), "User Library — Direct registry over a handle", () => {
    let fixture: FixtureDir
    beforeEach(() => { fixture = makeFixtureDir("direct") })
    afterEach(async () => { await cleanupFixture(fixture) })

    test("buildUserLibraryRegistry exposes nodes, connections, and the supplied libId", () => {
        const fs = getFS()
        const path = fs.join(fixture.dir, "fixture.mage")

        const created = createDocument(path, "Direct fixture")
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value

        const brush = makeBrushNode("Direct")
        const graph: DocumentGraph = {
            nodes: [{
                id: brush.id,
                type: brush.type,
                x: brush.x,
                y: brush.y,
                label: brush.label,
                inputs: brush.inputs,
                outputs: brush.outputs,
                params: brush.params ?? {},
                exported: true,
            } as unknown as AnyDocumentNode],
            connections: [],
        }
        handle.updateGraph(graph)
        handle.save()

        const reg = buildUserLibraryRegistry(handle, path, "fixture")
        try {
            expect(reg.libId).toBe("fixture")
            expect(reg.list().length).toBe(1)
            expect(reg.getAllNodes().length).toBe(1)
            expect(reg.getAllConnections().length).toBe(0)
            expect(reg.getAllBrushes().length).toBe(1)
        } finally {
            reg.close()
        }
    })
})
