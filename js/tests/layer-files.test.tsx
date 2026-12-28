// The autosave's layer files (#778 stage 1, docs/archive/design/layer-references-design.md).
// A painted layer's PNG lives once in the layer folder, named by its SHA-256,
// so an autosave archive can name it instead of carrying its bytes on every
// tick. Pinned here through the bindings the bake uses:
//  - a write is hashed and written off the main thread (the first look says
//    "running" when the app has a task queue), and lands as <sha256>.png
//    holding exactly the bytes;
//  - the hash is the bytes' SHA-256, computed natively;
//  - the same bytes again write no second file (content-addressed);
//  - a finished job is handed out once.

import { describe, test, expect, afterEach, wallSleep } from "./framework"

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

describe("layer files: one file per distinct layer content (#778)", () => {
    const dirs: string[] = []
    afterEach(() => {
        magerie.canvas!.setLayerFileFolder(null)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function freshFolder(tag: string): string {
        const f = magerie.fs.join(magerie.fs.tempDir, `magerie-layer-files-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(f)
        magerie.canvas!.setLayerFileFolder(f)
        return f
    }

    test("a write lands as <sha256>.png with exactly the bytes, hashed natively", async () => {
        const folder = freshFolder("write")
        expect(magerie.canvas!.layerFileFolder()).toBe(folder)
        const png = bytesOf(1)
        const job = magerie.canvas!.writeLayerFile(png)
        expect(job).toBeGreaterThan(0)
        const r = await finished(job)
        expect(r.state).toBe("done")
        expect(r.hash).toBe(magerie.crypto!.sha256(png))
        const path = magerie.fs.join(folder, `${r.hash ?? ""}.png`)
        const read = magerie.fs.readFileBuffer(path)
        expect(read.ok).toBe(true)
        if (read.ok) expect(magerie.crypto!.sha256(read.value)).toBe(r.hash ?? "")
        expect(magerie.canvas!.hasLayerFile(r.hash ?? "")).toBe(true)
        // Nothing but the file: no temp name left behind.
        const listed = magerie.fs.readDir(folder)
        expect(listed.ok ? listed.value.map(e => e.name) : []).toEqual([`${r.hash ?? ""}.png`])
    })

    test("the same bytes again write no second file", async () => {
        freshFolder("again")
        const before = magerie.canvas!.layerFilesWritten()
        const first = await finished(magerie.canvas!.writeLayerFile(bytesOf(2)))
        expect(first.state).toBe("done")
        expect(magerie.canvas!.layerFilesWritten()).toBe(before + 1)
        const second = await finished(magerie.canvas!.writeLayerFile(bytesOf(2)))
        expect(second.state).toBe("done")
        expect(second.hash).toBe(first.hash)
        expect(magerie.canvas!.layerFilesWritten()).toBe(before + 1)
    })

    test("the write runs off the main thread, and a finished job is handed out once", async () => {
        freshFolder("async")
        const job = magerie.canvas!.writeLayerFile(bytesOf(3, 1 << 20))
        // The worker cannot land it before this main-thread turn yields.
        expect(magerie.canvas!.takeLayerFileResult(job).state).toBe("running")
        const r = await finished(job)
        expect(r.state).toBe("done")
        expect(magerie.canvas!.takeLayerFileResult(job).state).toBe("unknown")
    })

    test("nothing to write is no job", () => {
        freshFolder("empty")
        expect(magerie.canvas!.writeLayerFile(new ArrayBuffer(0))).toBe(0)
    })
})
