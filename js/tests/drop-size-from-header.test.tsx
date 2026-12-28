// A dropped image sizes its node from the file's header (#1084):
// no pixels decoded on the main thread for it.
//
// embedAndProbeImage embedded the file, then decoded the embedded bytes
// (loadImageFromBytes) only to read the width and height, and released the
// texture; the pipeline decodes the image again for the node. The size is in
// the file's header.

import { describeIf, test, expect, afterEach } from "./framework"
import { embedAndProbeImage } from "../src/node-graph"
import { createDocument, embedFileToHandle, hasArchive, setAssetStagingDir } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { isEmbeddedAssetRef } from "../src/assets"
import { isGPUAvailable } from "../src/pipeline"
import { hasNativeFS } from "../src/fs"

const W = 300
const H = 200

describeIf(isGPUAvailable() && hasArchive() && hasNativeFS(), "a dropped image sizes its node from the file's header", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        for (const h of handles.splice(0)) h.close()
        setAssetStagingDir(null)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function setup(): { handle: DocumentHandle; dir: string } {
        const dir = magerie.fs.join(magerie.fs.tempDir, `drop-size-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        const staging = magerie.fs.join(dir, "session")
        magerie.fs.mkdir(staging, true)
        setAssetStagingDir(staging)
        const created = createDocument(magerie.fs.join(dir, "doc.mage"), "Drop Size")
        if (!created.ok) throw new Error(created.error.message)
        handles.push(created.value)
        return { handle: created.value, dir }
    }

    /** A W x H image file of `format`, as a person would drop it. */
    function imageFile(dir: string, format: "png" | "jpeg"): string {
        const px = new Uint8Array(W * H * 4)
        for (let i = 0; i < px.length; i += 4) { px[i] = (i / 4) % 251; px[i + 1] = 90; px[i + 2] = 200; px[i + 3] = 255 }
        const tex = magerie.gpu!.createTextureFromRGBA(px, W, H)
        const file = magerie.fs.join(dir, `dropped.${format === "png" ? "png" : "jpg"}`)
        expect(magerie.gpu!.exportTexture(tex, file, format, 90), `the ${format} is written`).toBe(true)
        magerie.gpu!.releaseTexture(tex)
        return file
    }

    /** Decodes the main thread makes while `run` runs. */
    function countingDecodes<T>(run: () => T): { value: T; decodes: number } {
        const gpu = magerie.gpu! as unknown as Record<string, (...a: unknown[]) => unknown>
        const names = ["loadImageFromBytes", "loadImageFromFile"]
        const saved = names.map(n => gpu[n])
        let decodes = 0
        names.forEach((n, k) => { gpu[n] = (...a: unknown[]) => { decodes++; return saved[k](...a) } })
        try {
            return { value: run(), decodes }
        } finally {
            names.forEach((n, k) => { gpu[n] = saved[k] })
        }
    }

    for (const format of ["png", "jpeg"] as const) {
        test(`a dropped ${format}: its size, and no pixels decoded for it`, () => {
            const { handle, dir } = setup()
            const file = imageFile(dir, format)
            const doc = { embedFile: (p: string) => embedFileToHandle(handle, p), readAsset: (ref: string) => handle.readAsset(ref) }
            const { value, decodes } = countingDecodes(() => embedAndProbeImage(file, doc))
            expect(isEmbeddedAssetRef(value.assetRef), "liveness: the drop is embedded").toBe(true)
            expect(value.dims ? `${value.dims.width}x${value.dims.height}` : "no size").toBe(`${W}x${H}`)
            expect(decodes, "decodes on the main thread to size the node").toBe(0)
        })
    }

    test("the header's size is the decoder's size", () => {
        const { dir } = setup()
        for (const format of ["png", "jpeg"] as const) {
            const file = imageFile(dir, format)
            const decoded = magerie.gpu!.loadImageFromFile(file)
            expect(decoded !== undefined, "liveness: it decodes").toBe(true)
            magerie.gpu!.releaseTexture(decoded!.textureId)
            const header = magerie.gpu!.probeImageSize?.(file)
            expect(header ? `${header.width}x${header.height}` : "no probe").toBe(`${decoded!.width}x${decoded!.height}`)
        }
    })
})
