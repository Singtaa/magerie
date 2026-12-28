// The Video node: a video held whole inside the .mage document, so a pasted
// video is 100% in that doc. Cmd+V of a video file copied in Finder, or of a
// video's address, makes one. The bytes go in on a worker (stageFileAsync)
// and come back out for playback on a worker, a chunk at a time, into the OS
// video cache (magerie.video.extractEmbedded): AVFoundation and Media
// Foundation take only a path, and neither direction reads the video whole
// into JS.

import React from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, flushAll, stubNative, primaryModifier, settle, repoPath } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { _lastPasteDecisionForTests } from "../src/node-graph/testing"
import { DocumentProvider } from "../src/context"
import { createDocument, openDocumentForEdit, setAssetStagingDir, hasArchive } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { assetIdFromRef } from "../src/assets"
import { hasNativeFS } from "../src/fs"
import { nodeRegistry } from "../src/nodes"
import { createMockContext } from "./test-helpers"
import { TEST_PORTS } from "./ports"
import type { NodeGraphAction, GraphNode } from "../src/node-graph/types"
import type { VideoCompositionDesc } from "../src/video"

const MB = 1024 * 1024
const videoReady = typeof magerie !== "undefined" && !!magerie.video?.isAvailable?.() && hasArchive() && hasNativeFS()

function freshDir(tag: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(dir, true)
    return dir
}

function copyFixture(to: string): number {
    const bytes = magerie.fs.readFileBuffer(repoPath("js/tests/fixtures/video/tiny.mp4"))
    if (!bytes.ok) throw new Error(bytes.error.message)
    const wrote = magerie.fs.writeFileBuffer(to, bytes.value)
    if (!wrote.ok) throw new Error(wrote.error.message)
    return bytes.value.byteLength
}

function pressPaste(): void {
    magerie.injectKeyboardEvent("down", "v", "KeyV", primaryModifier())
    magerie.injectKeyboardEvent("up", "v", "KeyV", primaryModifier())
    advanceFrames(2)
}

async function pump(what: string, until: () => boolean, budgetMs = 10000): Promise<void> {
    await settle(what, () => { flushAll(); return until() }, { budgetMs })
}

function clipPath(desc: VideoCompositionDesc): string {
    return desc.tracks[0]?.clips[0]?.sourceRef.path ?? ""
}

describeIf(videoReady, "Video node: Cmd+V puts a video inside the document", () => {
    let dir = ""
    let docPath = ""
    let doc: DocumentHandle | null = null
    const added: GraphNode[] = []
    const failures: string[] = []

    beforeEach(() => {
        dir = freshDir("video-embed")
        added.length = 0
        failures.length = 0
        setAssetStagingDir(magerie.fs.join(dir, "session"))
        magerie.fs.mkdir(magerie.fs.join(dir, "session"), true)
        magerie.video.setProxyCacheDir(magerie.fs.join(dir, "cache"))
        docPath = magerie.fs.join(dir, "board.mage")
        const created = createDocument(docPath, "board")
        if (!created.ok) throw new Error(created.error.message)
        doc = created.value
        expect(doc.save().ok).toBe(true)
        const realFail = magerie.progress.fail.bind(magerie.progress)
        stubNative(magerie.progress, "fail", (id: number, message?: string) => { failures.push(message ?? ""); realFail(id, message) })
        mountTestHarness(
            <DocumentProvider handle={doc}>
                <NodeGraphTestWrapper
                    initialGraph={{ nodes: [], connections: [] }}
                    onAction={(a: NodeGraphAction) => {
                        if (a.type === "addNode") added.push(a.node)
                        if (a.type === "addNodes") added.push(...a.nodes)
                    }}
                />
            </DocumentProvider>,
        )
        advanceFrames(2)
    })

    afterEach(() => {
        magerie.copyToClipboard("")
        doc?.close()
        doc = null
        setAssetStagingDir(null)
        magerie.video.setProxyCacheDir("")
        if (magerie.fs.exists(dir)) magerie.fs.deleteRecursive(dir)
    })

    test("a video file copied in Finder becomes a Video node holding its bytes; it plays with the file gone and the board reopened", async () => {
        const src = magerie.fs.join(dir, "Drone Shot.mp4")
        const size = copyFixture(src)
        magerie._setClipboardForTests?.({ filePaths: [src], text: "Drone Shot.mp4" })
        pressPaste()
        expect(_lastPasteDecisionForTests()?.chosen?.kind).toBe("files")
        await pump("the pasted video's node", () => added.length > 0)

        const node = added[0]
        expect([node.type, node.label]).toEqual(["video", "Drone Shot"])
        const p = node.params as Record<string, unknown>
        expect(String(p.assetRef).startsWith("assets/"), "the node names its bytes in the document").toBe(true)
        expect("sourcePath" in p, "and no file on disk").toBe(false)
        expect((p.width as number) > 0 && (p.duration as number) > 0, "probed when it landed").toBe(true)
        const id = assetIdFromRef(String(p.assetRef))!
        expect(doc!.locateAsset(id) !== null, "the bytes are the document's").toBe(true)

        // The source goes; the board is saved, closed and opened again, with
        // an empty video cache.
        magerie.fs.delete(src)
        const graph = { nodes: [node], connections: [] }
        await doc!.prepareSave?.(graph as never)
        doc!.updateGraph(graph as never)
        expect(doc!.save().ok).toBe(true)
        doc!.close()
        const reopened = openDocumentForEdit(docPath)
        if (!reopened.ok) throw new Error(reopened.error.message)
        doc = reopened.value
        magerie.video.setProxyCacheDir(magerie.fs.join(dir, "cache-after-reopen"))

        const def = nodeRegistry.get("video")
        expect(def !== undefined, "the Video node is registered").toBe(true)
        const handle = doc
        const out = await def!.execute(p as never, createMockContext({ locateAsset: (ref: string) => handle.locateAsset(ref) }))
        const output = out[0]?.output as { type: string; descriptor?: VideoCompositionDesc }
        expect(output.type).toBe("video")
        const playable = clipPath(output.descriptor!)
        expect(playable.startsWith(magerie.fs.join(dir, "cache-after-reopen")), "it plays from the video cache").toBe(true)
        expect(magerie.fs.stat(playable).ok && (magerie.fs.stat(playable) as { value: { size: number } }).value.size).toBe(size)
        const info = await new Promise<{ width: number } | null>(r => magerie.video.probe(playable, i => r(i)))
        expect(info?.width).toBe(p.width as number)
    })

    test("two pastes in a row never overlap, the name tag under each node included", async () => {
        const src = magerie.fs.join(dir, "Harbour.mp4")
        copyFixture(src)
        for (let i = 1; i <= 2; i++) {
            magerie._setClipboardForTests?.({ filePaths: [src], text: "Harbour.mp4" })
            pressPaste()
            await pump(`paste ${i}'s node`, () => added.length === i)
        }
        await pump("both name tags and posters drawn", () => added.every(n => !!magerie.findElementByTestId(`node-title-pill-${n.id}`) && !!magerie.findElementByTestId(`video-poster-${n.id}`)))
        const rect = (id: string) => magerie.findElementByTestId(id)!.getScreenRect()
        const meet = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
            a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
        const [first, second] = added
        for (const [n, other] of [[first, second], [second, first]]) {
            const tag = rect(`node-title-pill-${n.id}`)
            expect(tag.height > 0, "the tag is drawn").toBe(true)
            expect(meet(tag, rect(`video-poster-${other.id}`)), `${n.id}'s name tag lies on the other node`).toBe(false)
            expect(meet(tag, rect(`node-title-pill-${other.id}`)), "the two name tags meet").toBe(false)
        }
        expect(meet(rect(`video-poster-${first.id}`), rect(`video-poster-${second.id}`)), "the nodes overlap").toBe(false)
    })

    test("a video's address downloads into a Video node named for the file, and the download is not left behind", async () => {
        let dest = ""
        let progressed = false
        stubNative(magerie.http, "download", (opts: { url: string; destPath: string }, cb: { onProgress?: (r: number, t: number) => void; onComplete: (r: { ok: boolean; status: number; bytesWritten: number }) => void }) => {
            dest = opts.destPath
            const n = copyFixture(opts.destPath)
            setTimeout(() => {
                cb.onProgress?.(n / 2, n)
                progressed = true
                cb.onComplete({ ok: true, status: 200, bytesWritten: n })
            }, 1)
            return { cancel() {} }
        })
        magerie._setClipboardForTests?.({ text: "https://cdn.example.com/clips/Harbour%20Dawn.mp4" })
        pressPaste()
        expect(_lastPasteDecisionForTests()?.chosen?.kind).toBe("mediaUrl")
        await pump("the downloaded video's node", () => added.length > 0)
        expect(progressed).toBe(true)
        expect([added[0].type, added[0].label]).toEqual(["video", "Harbour Dawn"])
        expect(doc!.locateAsset(String((added[0].params as { assetRef?: string }).assetRef)) !== null).toBe(true)
        expect(dest !== "" && !magerie.fs.exists(dest), "the temporary download is removed").toBe(true)
        expect(failures).toEqual([])
    })

    test("an address behind a sign-in makes nothing and says what to do", async () => {
        const port = TEST_PORTS.pasteVideoSignIn
        expect(magerie.mcp.startServer(port, () => ({ status: 403, contentType: "text/html", body: "<html><body>Please sign in</body></html>" }))).toBe(true)
        try {
            magerie._setClipboardForTests?.({ text: `http://127.0.0.1:${port}/members/clip.mp4` })
            pressPaste()
            await pump("the paste's failure", () => failures.length > 0)
            expect(failures[0]).toContain("sign-in")
            expect(added).toEqual([])
        } finally {
            magerie.mcp.stopServer()
        }
    })

    test("an address that answers with a web page makes nothing and says what to do", async () => {
        const port = TEST_PORTS.pasteVideoPage
        expect(magerie.mcp.startServer(port, () => ({ status: 200, contentType: "text/html", body: "<!DOCTYPE html><html><body>Log in to watch</body></html>" }))).toBe(true)
        try {
            magerie._setClipboardForTests?.({ text: `http://127.0.0.1:${port}/watch/clip.mp4` })
            pressPaste()
            await pump("the paste's failure", () => failures.length > 0)
            expect(failures[0]).toContain("web page")
            expect(added).toEqual([])
        } finally {
            magerie.mcp.stopServer()
        }
    })
})

describeIf(videoReady, "embedded video plays from the OS cache, never read whole into JS", () => {
    let dir = ""
    let doc: DocumentHandle | null = null

    beforeEach(() => {
        dir = freshDir("video-extract")
        setAssetStagingDir(magerie.fs.join(dir, "session"))
        magerie.fs.mkdir(magerie.fs.join(dir, "session"), true)
        magerie.video.setProxyCacheDir(magerie.fs.join(dir, "cache"))
        const created = createDocument(magerie.fs.join(dir, "board.mage"), "board")
        if (!created.ok) throw new Error(created.error.message)
        doc = created.value
        expect(doc.save().ok).toBe(true)
    })

    afterEach(() => {
        doc?.close()
        doc = null
        setAssetStagingDir(null)
        magerie.video.setProxyCacheDir("")
        if (magerie.fs.exists(dir)) magerie.fs.deleteRecursive(dir)
    })

    function extract(at: { path: string; id: string; hash: string }): Promise<string> {
        return new Promise(r => magerie.video.extractEmbedded!(at.path, at.id, at.hash, p => r(p)))
    }

    // 6 MB: three times the heap bound below, so a whole read into JS fails
    // it; no bigger, since a full run's writes hold a budget (#1158).
    test("a 6 MB asset comes out whole, named by its hash, with no JS heap growth; a second ask is a cache hit", async () => {
        expect(typeof magerie.video.extractEmbedded).toBe("function")
        const src = magerie.fs.join(dir, "big.bin")
        {
            const a = new Uint8Array(6 * MB)
            for (let i = 0; i < a.length; i += 4096) { a[i] = (i / 4096) & 255; a[i + 1] = 7 }
            expect(magerie.fs.writeFileBuffer(src, a.buffer as ArrayBuffer).ok).toBe(true)
        }
        expect(await doc!.stageFileAsync("big.mp4", "importedImage", src)).toBe(true)
        const at = doc!.locateAsset("big.mp4")!
        magerie.runGC()
        const before = magerie.jsMemoryUsage().mallocSize
        const out = await extract(at)
        magerie.runGC()
        const grew = (magerie.jsMemoryUsage().mallocSize - before) / MB
        expect(out.endsWith(`${at.hash}.mp4`), `named by the hash: ${out}`).toBe(true)
        const st = magerie.fs.stat(out)
        expect(st.ok && st.value.size).toBe(6 * MB)
        expect(grew, "JS heap growth in MB").toBeLessThan(2)
        expect(await extract(at)).toBe(out)
    })

    test("a hash the store does not hold answers empty and leaves no file", async () => {
        const src = magerie.fs.join(dir, "small.mp4")
        copyFixture(src)
        expect(await doc!.stageFileAsync("small.mp4", "importedImage", src)).toBe(true)
        const at = doc!.locateAsset("small.mp4")!
        const wrong = "0".repeat(64)
        expect(await extract({ ...at, hash: wrong })).toBe("")
        expect(magerie.fs.exists(magerie.fs.join(dir, "cache", `e-${wrong}.mp4`))).toBe(false)
    })

    test("the cache trims an extracted video like a proxy, and keeps it while named", async () => {
        const src = magerie.fs.join(dir, "small.mp4")
        copyFixture(src)
        expect(await doc!.stageFileAsync("small.mp4", "importedImage", src)).toBe(true)
        const at = doc!.locateAsset("small.mp4")!
        const out = await extract(at)
        expect(out !== "").toBe(true)
        magerie.video.trimProxyCache(1, [`e-${at.hash}`])
        expect(magerie.fs.exists(out), "kept while the document names it").toBe(true)
        const r = magerie.video.trimProxyCache(1, [])
        expect(r.removedFiles).toBe(1)
        expect(magerie.fs.exists(out)).toBe(false)
    })
})
