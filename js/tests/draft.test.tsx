// Draft (untitled-document) helper tests
//
// Covers js/src/document/draft.ts. The draft system makes the App's
// DocumentHandle always-live: untitled docs are real .mage files in
// tempDir until the user picks a real path.

import { describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { getFS, hasNativeFS } from "../src/fs"
import {
    hasArchive,
    isDraftPath,
    createDraftDocument,
    deleteDraftIfDraftPath,
    purgeStaleDrafts,
} from "../src/document"

describeIf(hasArchive() && hasNativeFS(), "draft documents", () => {
    let createdPaths: string[] = []

    beforeEach(() => {
        createdPaths = []
    })

    afterEach(async () => {
        const fs = getFS()
        for (const p of createdPaths) {
            if (await fs.exists(p)) {
                try { await fs.delete(p) } catch { /* ignore */ }
            }
        }
    })

    test("createDraftDocument materializes a .mage in tempDir", async () => {
        const result = createDraftDocument("Smoke Test")
        expect(result.ok).toBe(true)
        if (!result.ok) return

        const handle = result.value
        createdPaths.push(handle.filePath)

        expect(handle.filePath.endsWith(".mage")).toBe(true)
        expect(await getFS().exists(handle.filePath)).toBe(true)
        expect(handle.document.meta.name).toBe("Smoke Test")

        handle.close()
    })

    test("isDraftPath matches paths produced by createDraftDocument", () => {
        const result = createDraftDocument()
        expect(result.ok).toBe(true)
        if (!result.ok) return

        const handle = result.value
        createdPaths.push(handle.filePath)

        expect(isDraftPath(handle.filePath)).toBe(true)
        // Sanity: a non-draft path doesn't match.
        expect(isDraftPath("/Users/me/Documents/work.mage")).toBe(false)
        // Same tempDir but wrong prefix doesn't match either.
        const fs = getFS()
        expect(isDraftPath(fs.join(fs.tempDir, "regular-file.mage"))).toBe(false)

        handle.close()
    })

    test("deleteDraftIfDraftPath removes draft files", async () => {
        const result = createDraftDocument()
        expect(result.ok).toBe(true)
        if (!result.ok) return

        const handle = result.value
        const path = handle.filePath
        handle.close()

        const fs = getFS()
        expect(await fs.exists(path)).toBe(true)
        deleteDraftIfDraftPath(path)
        expect(await fs.exists(path)).toBe(false)
    })

    test("deleteDraftIfDraftPath is a no-op for non-draft paths", async () => {
        const fs = getFS()
        // Create a regular .mage file in tempDir that does NOT match the
        // draft prefix; deleteDraftIfDraftPath must leave it alone.
        const path = fs.join(fs.tempDir, `magerie-test-keepme-${Date.now()}.mage`)
        await fs.writeFile(path, "{}")
        createdPaths.push(path)

        deleteDraftIfDraftPath(path)
        expect(await fs.exists(path)).toBe(true)
    })

    test("purgeStaleDrafts skips fresh drafts", async () => {
        // Just-created drafts are well within the 24h window — purge
        // should not touch them.
        const result = createDraftDocument()
        expect(result.ok).toBe(true)
        if (!result.ok) return
        const handle = result.value
        createdPaths.push(handle.filePath)
        handle.close()

        purgeStaleDrafts()
        expect(await getFS().exists(handle.filePath)).toBe(true)
    })

    test("Save-As migrates assets from draft to user-chosen path", () => {
        // The whole point of the always-live handle: an asset embedded into
        // the draft (via handle.writeAsset, which is what embedBuffer maps
        // to) survives the draft → real-path migration done by the App's
        // saveToPath. We can't run the App here, so we exercise the same
        // primitives directly: write into a draft, snapshot+replay into a
        // sibling handle, verify the asset is present in both BlobStores.
        const fs = getFS()
        const draftRes = createDraftDocument("Migration Source")
        expect(draftRes.ok).toBe(true)
        if (!draftRes.ok) return
        const draft = draftRes.value
        createdPaths.push(draft.filePath)

        const bytes = new Uint8Array([1, 2, 3, 4]).buffer
        draft.writeAsset("import-test.png", "importedImage", bytes)

        // Snapshot (mirrors saveToPath at js/src/index.tsx).
        const snapshot = draft.document.assets.map(a => ({
            id: a.id,
            type: a.type,
            data: draft.readAsset(a.id),
        }))
        draft.close()

        // The draft file itself can stay around for now; createdPaths tears
        // it down at the end. We are only verifying the migration shape.
        const realPath = fs.join(fs.tempDir, `magerie-real-${Date.now()}.mage`)
        createdPaths.push(realPath)

        const realRes = isDraftPath(realPath)
            ? null
            : (() => {
                // Lazy import to avoid a top-level dep on createDocument that
                // would shadow the draft barrel. createDocument is safe here
                // because we know hasArchive() above gated the suite.
                const mod = require("../src/document/io")
                return mod.createDocument(realPath, "Migration Target") as ReturnType<typeof createDraftDocument>
            })()
        expect(realRes && realRes.ok).toBe(true)
        if (!realRes || !realRes.ok) return
        const real = realRes.value

        for (const s of snapshot) {
            if (!s.data) continue
            real.writeAsset(s.id, s.type, s.data)
        }

        const roundtripped = real.readAsset("import-test.png")
        expect(roundtripped).toBeDefined()
        if (roundtripped) {
            expect(Array.from(new Uint8Array(roundtripped))).toEqual([1, 2, 3, 4])
        }
        real.close()
    })
})
