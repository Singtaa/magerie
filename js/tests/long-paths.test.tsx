// Paths past Windows' MAX_PATH (#949). The draft sits at about TEMP + 100
// chars and the layer files (64-hex names) at about TEMP + 126, so a TEMP over
// ~150 chars put them past 260 and Win32 refused them: no draft, no document.
// Pinned past 260 on both platforms; macOS (PATH_MAX 1024) passes as is.

import { describeIf, test, expect, afterEach, wallSleep } from "./framework"
import { hasArchive, createDraftDocument, openDocumentForEdit, openDocumentReadOnly } from "../src/document"

// Past CreateDirectoryW's 248.
const LONG_FOLDER = 250

function bytesOf(seed: number, length = 4096): ArrayBuffer {
    const out = new Uint8Array(length)
    for (let i = 0; i < length; i++) out[i] = (i * 31 + seed * 97) & 0xff
    return out.buffer
}

async function finished(job: number): Promise<{ state: string; hash?: string }> {
    const start = Date.now()
    for (;;) {
        const r = magerie.canvas!.takeLayerFileResult(job)
        if (r.state !== "running" || Date.now() - start > 5000) return r
        await wallSleep(5)
    }
}

describeIf(hasArchive(), "paths past 260 chars (#949)", () => {
    const roots: string[] = []
    afterEach(() => {
        magerie.canvas!.setLayerFileFolder(null)
        for (const r of roots.splice(0)) if (magerie.fs.exists(r)) magerie.fs.deleteRecursive(r)
    })

    function deepFolder(tag: string): string {
        const fs = magerie.fs
        const root = fs.join(fs.tempDir, `magerie-949-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        roots.push(root)
        let dir = root
        for (let i = 0; dir.length < LONG_FOLDER; i++) dir = fs.join(dir, `seg${i}-${"x".repeat(36)}`)
        return dir
    }

    test("the file layer makes, writes, reads, lists, moves and deletes there", () => {
        const fs = magerie.fs
        const dir = deepFolder("fs")
        expect(fs.mkdir(dir, true).ok).toBe(true)
        const file = fs.join(dir, `${"f".repeat(24)}.txt`)
        expect(file.length).toBeGreaterThan(260)

        expect(fs.writeFile(file, "long").ok).toBe(true)
        const read = fs.readFile(file)
        expect(read.ok && read.value).toBe("long")
        expect(fs.stat(file).ok).toBe(true)
        const listed = fs.readDir(dir)
        expect(listed.ok ? listed.value.map(e => e.name) : []).toEqual([fs.basename(file)])

        expect(fs.writeFileAtomic(file, "atomic").ok).toBe(true)
        const copy = fs.join(dir, `${"c".repeat(24)}.txt`)
        expect(fs.copy(file, copy).ok).toBe(true)
        const moved = fs.join(dir, `${"m".repeat(24)}.txt`)
        expect(fs.rename(copy, moved).ok).toBe(true)
        const back = fs.readFile(moved)
        expect(back.ok && back.value).toBe("atomic")
        expect(fs.delete(moved).ok).toBe(true)
        expect(fs.exists(moved)).toBe(false)

        expect(fs.deleteRecursive(roots[0]).ok).toBe(true)
        expect(fs.exists(roots[0])).toBe(false)
    })

    test("a draft there opens, takes a write and reopens", () => {
        const dir = deepFolder("draft")
        const created = createDraftDocument("Long Path", dir)
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const path = created.value.filePath
        expect(path.startsWith(dir)).toBe(true)
        expect(path.length).toBeGreaterThan(260)

        created.value.writeAsset("long-asset", "importedImage", bytesOf(1))
        created.value.close()

        const reopened = openDocumentForEdit(path)
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        const asset = reopened.value.readAsset("long-asset")
        expect(asset ? magerie.crypto!.sha256(asset) : "").toBe(magerie.crypto!.sha256(bytesOf(1)))
        reopened.value.close()

        const readOnly = openDocumentReadOnly(path)
        expect(readOnly.ok).toBe(true)
        if (readOnly.ok) readOnly.value.close()
    })

    test("layer files there are written, found and imported", async () => {
        const folder = deepFolder("layers")
        magerie.canvas!.setLayerFileFolder(folder)
        const png = bytesOf(2)
        const r = await finished(magerie.canvas!.writeLayerFile(png))
        expect(r.state).toBe("done")
        const hash = r.hash ?? ""
        expect(magerie.fs.join(folder, `${hash}.png`).length).toBeGreaterThan(260)
        expect(magerie.canvas!.hasLayerFile(hash)).toBe(true)

        const draft = createDraftDocument("Layer Import", deepFolder("import"))
        expect(draft.ok).toBe(true)
        if (!draft.ok) return
        expect(draft.value.importLayerFile("layer-0", hash)).toBe(true)
        const asset = draft.value.readAsset("layer-0")
        expect(asset ? magerie.crypto!.sha256(asset) : "").toBe(hash)
        draft.value.close()
    })
})
