// MAL Loader Tests
//
// Two surfaces:
//   1. Robustness: if `assets/mal/library.mage` is missing (fresh clone,
//      accidental deletion, etc.) `seedMalIfMissing` bootstraps an empty
//      valid file.
//   2. Correctness: the loader opens both empty and non-empty .mage files
//      cleanly, and concurrent open as a user doc + as the read-only
//      singleton does not deadlock or throw.
//
// MAL ships empty by default — every brush comes from us editing it
// in-app. So the loader-level tests don't assume any specific node id
// in the bundled file; brush-surfacing tests live in mal-resolver.test
// and use a temp fixture .mage with seeded content.

import { describeIf, test, expect, beforeEach, afterEach } from "./framework"
import {
    hasArchive,
    openDocumentForEdit,
    createDocument,
    type DocumentGraph,
    type AnyDocumentNode,
} from "../src/document"
import { hasNativeFS, getFS } from "../src/fs"
import {
    loadMal,
    seedMalIfMissing,
    resolveMalWritePath,
} from "../src/mal"
import { createGraphNode } from "../src/node-graph"

// The test runner CWD is the cmake build dir, so we resolve relative to
// the parent (project root). Loader's MAL_SEARCH_PATHS already includes
// `../assets/...`; re-use the same probe logic for the write path.
function getMalPath(): string {
    const writePath = resolveMalWritePath()
    if (!writePath) {
        throw new Error(
            "No writable MAL path candidate found — assets/mal/ is missing on disk",
        )
    }
    return writePath
}

describeIf(hasArchive() && hasNativeFS(), "MAL Loader — bundled file", () => {
    test("seedMalIfMissing creates the file when absent (idempotent on existing)", async () => {
        const fs = getFS()
        const path = getMalPath()
        const exists = await fs.exists(path)
        const seeded = seedMalIfMissing(path)
        if (!seeded.ok) {
            throw new Error(`seedMalIfMissing failed at ${path}: ${seeded.error}`)
        }
        expect(seeded.ok).toBe(true)
        // If we just created it, "created" must be true; if it was already
        // there, "created" must be false. Either way the file ends up valid.
        expect(seeded.created).toBe(!exists)
        expect(await fs.exists(path)).toBe(true)
    })

    test("loadMal opens the bundled file (may be empty)", () => {
        const result = loadMal()
        expect(result.ok).toBe(true)
        if (!result.ok) return
        const reg = result.registry
        try {
            // The bundled file ships empty by default. Either way the
            // loader returns a valid registry with a list() that's a
            // proper array.
            expect(Array.isArray(reg.list())).toBe(true)
        } finally {
            reg.close()
        }
    })

    test("loadMal reports a structured error when no candidate path matches", () => {
        const result = loadMal({ candidatePaths: ["nope/does-not-exist.mage"] })
        expect(result.ok).toBe(false)
        if (result.ok) return
        expect(result.error).toContain("not found")
    })

    test("opening MAL as a regular doc while the singleton is loaded does not crash", () => {
        // The MAL singleton holds an open SQLite handle. Opening the
        // same .mage file as a user document must not deadlock or throw.
        // SQLite tolerates multiple readers regardless of journal mode;
        // our higher levels just need to not collide on the JS side.
        const path = getMalPath()
        const seeded = seedMalIfMissing(path)
        if (!seeded.ok) throw new Error(`seedMalIfMissing failed: ${seeded.error}`)

        const reg = loadMal()
        expect(reg.ok).toBe(true)
        if (!reg.ok) return

        try {
            const docResult = openDocumentForEdit(path)
            expect(docResult.ok).toBe(true)
            if (!docResult.ok) return
            // Just verify the second open succeeds without crashing.
            // Don't assert on contents — the bundled file is empty by
            // default.
            docResult.value.close()
        } finally {
            reg.registry.close()
        }
    })
})

describeIf(hasArchive() && hasNativeFS(), "MAL Loader — fixture .mage with content", () => {
    let testDir: string
    let fixturePath: string

    beforeEach(() => {
        const fs = getFS()
        const t = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
        testDir = fs.join(fs.tempDir, `magerie-mal-loader-fixture-${t}`)
        fs.mkdir(testDir)
        fixturePath = fs.join(testDir, "fixture-mal.mage")
    })

    afterEach(async () => {
        const fs = getFS()
        if (testDir) await fs.deleteRecursive(testDir)
    })

    test("registry.list / listByType / getMeta reflect the same brush set", () => {
        const fixture = createDocument(fixturePath, "Fixture MAL")
        if (!fixture.ok) throw new Error(`createDocument failed: ${fixture.error.message}`)
        const handle = fixture.value
        const brush = createGraphNode({ type: "brush", x: 0, y: 0, label: "Charcoal" })
        brush.exported = true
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
                exported: brush.exported,
            } as unknown as AnyDocumentNode],
            connections: [],
        }
        handle.updateGraph(graph)
        handle.save()
        handle.close()

        const result = loadMal({ candidatePaths: [fixturePath] })
        if (!result.ok) throw new Error(`loadMal failed: ${result.error}`)
        const reg = result.registry
        try {
            const all = reg.list()
            const brushesOnly = reg.listByType("brush")
            for (const m of all) {
                if (m.type === "brush") {
                    expect(brushesOnly.find(b => b.id === m.id)).toBeDefined()
                }
            }
            const meta = reg.getMeta(brush.id)
            expect(meta).toBeDefined()
            expect(meta?.type).toBe("brush")
        } finally {
            reg.close()
        }
    })

    test("loadMal opens via the immutable path — no -wal / -shm sidecars next to the fixture", async () => {
        const fs = getFS()
        const t = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
        const fixtureDir = fs.join(fs.tempDir, `magerie-mal-sidecar-${t}`)
        fs.mkdir(fixtureDir)
        const fixturePath = fs.join(fixtureDir, "fixture.mage")

        // Write a fresh fixture, close cleanly, sweep stale sidecars.
        const writer = createDocument(fixturePath, "Sidecar fixture")
        if (!writer.ok) throw new Error(writer.error.message)
        writer.value.save()
        writer.value.close()
        for (const suffix of ["-wal", "-shm"]) {
            const p = `${fixturePath}${suffix}`
            if (await fs.exists(p)) await fs.delete(p)
        }

        const result = loadMal({ candidatePaths: [fixturePath] })
        try {
            expect(result.ok).toBe(true)
            if (!result.ok) return
            // Read-only / immutable open — no sidecars should appear.
            expect(await fs.exists(fixturePath)).toBe(true)
            expect(await fs.exists(`${fixturePath}-wal`)).toBe(false)
            expect(await fs.exists(`${fixturePath}-shm`)).toBe(false)
        } finally {
            if (result.ok) result.registry.close()
            await fs.deleteRecursive(fixtureDir)
        }
    })

    // #1158: a load copied the whole library each time, 6.9 MB a call, 32
    // calls in one test file. Loads of an unchanged source share one copy.
    test("loads of an unchanged source share one copy, gone when the last registry closes (#1158)", () => {
        const a = createDocument(fixturePath, "Fixture MAL")
        if (!a.ok) throw new Error(`createDocument failed: ${a.error.message}`)
        a.value.save()
        a.value.close()
        const dir = magerie.fs.processCacheDir("magerie-mal-source")
        const copiesNow = () => {
            const r = dir ? magerie.fs.readDir(dir) : null
            return r && r.ok ? r.value.filter(e => e.isFile && e.name.endsWith(".mage")).length : -1
        }
        const before = copiesNow()
        expect(before >= 0, "liveness: the cache folder lists").toBe(true)
        const first = loadMal({ candidatePaths: [fixturePath] })
        const second = loadMal({ candidatePaths: [fixturePath] })
        if (!first.ok || !second.ok) throw new Error("loadMal failed")
        expect(copiesNow() - before, "copies the two loads made").toBe(1)
        first.registry.close()
        expect(copiesNow() - before, "the copy stays while a registry reads it").toBe(1)
        second.registry.close()
        expect(copiesNow() - before, "the last close deleted it").toBe(0)
    })

    // #1061: an app run from a checkout held assets/mal/library.mage, so on
    // Windows a pull, reset or checkout couldn't replace it, and a copy over
    // it in place changed the bytes under the loaded (immutable) handle.
    test("rewriting the source in place leaves a loaded library reading its own bytes (#1061)", () => {
        const fs = getFS()
        const blob = new Uint8Array(65536)
        for (let i = 0; i < blob.length; i++) blob[i] = (i * 7) & 255
        const a = createDocument(fixturePath, "Fixture MAL")
        if (!a.ok) throw new Error(`createDocument failed: ${a.error.message}`)
        expect(a.value.writeAsset("grain-1061", "importedImage", blob.buffer)).toBe(true)
        a.value.save()
        a.value.close()
        // A much smaller library: the blob's pages lie past its end.
        const otherPath = fs.join(testDir, "other-mal.mage")
        const b = createDocument(otherPath, "Other MAL")
        if (!b.ok) throw new Error(`createDocument failed: ${b.error.message}`)
        b.value.save()
        b.value.close()

        const result = loadMal({ candidatePaths: [fixturePath] })
        if (!result.ok) throw new Error(`loadMal failed: ${result.error}`)
        const reg = result.registry
        try {
            // What a pull or a `cp` does to the checkout's file while the app runs.
            expect(magerie.fs.copy(otherPath, fixturePath).ok).toBe(true)
            const back = reg.readBlob("grain-1061")
            expect(back?.byteLength).toBe(65536)
            expect(new Uint8Array(back!)[4097]).toBe((4097 * 7) & 255)
        } finally {
            reg.close()
        }
    })
})
