// Copy and paste of a node holding a video inside the document (the Video
// node) moves no video bytes through JS: an embedded asset can be up to the
// 954 MB cap, and a read of it whole on the main thread would stall Cmd+C. A
// large asset travels as the file the OS video cache holds for playback,
// named by its hash, and a paste into another document stages that file on
// a worker before the node lands. A paste into the same document moves
// nothing.

import React from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, stubNative, primaryModifier, settle } from "./framework"
import { NodeGraphWithProviders, selectNode } from "./node-graph-utils"
import { DocumentProvider } from "../src/context"
import { hasArchive, createDocument, setAssetStagingDir, type DocumentHandle } from "../src/document"
import { hasNativeFS } from "../src/fs"
import type { GraphNode } from "../src/graph-model"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"

const CMD = primaryModifier()
const MB = 1024 * 1024
const videoReady = typeof magerie !== "undefined" && !!magerie.video?.extractEmbedded && !!magerie.blobstore?.countThreadIoForTests && hasArchive() && hasNativeFS()

describeIf(videoReady, "a copied Video node's video never passes through JS", () => {
    let dir = ""
    let actions: NodeGraphAction[] = []
    const open: DocumentHandle[] = []

    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.tempDir, `magerie-video-copy-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.fs.mkdir(magerie.fs.join(dir, "session"), true)
        setAssetStagingDir(magerie.fs.join(dir, "session"))
        magerie.video.setProxyCacheDir(magerie.fs.join(dir, "cache"))
        actions = []
        // Copy writes "" to the OS clipboard; a fixed count keeps the
        // in-memory package the paste source, as in the app.
        stubNative(magerie, "getClipboardChangeCount", () => 1131)
    })
    afterEach(() => {
        magerie.blobstore!.countThreadIoForTests(false)
        for (const h of open.splice(0)) { try { h.close() } catch { /* already closed */ } }
        setAssetStagingDir(null)
        magerie.video.setProxyCacheDir("")
        if (magerie.fs.exists(dir)) magerie.fs.deleteRecursive(dir)
    })

    function newDoc(name: string): DocumentHandle {
        const created = createDocument(magerie.fs.join(dir, `${name}.mage`), name)
        if (!created.ok) throw new Error(created.error.message)
        open.push(created.value)
        expect(created.value.save().ok).toBe(true)
        return created.value
    }

    /** A 9 MB asset in `doc`'s staging store, as a paste of a video leaves it:
     *  just past the 8 MB above which a copy carries an asset as a file
     *  (assetCarry.ts), and over the 2 MB a main-thread read may hold, so a
     *  whole read fails the bound. No bigger: each MB staged is written
     *  several times, and a full run's writes hold a budget (#1158). */
    async function stageBigVideo(doc: DocumentHandle): Promise<string> {
        const src = magerie.fs.join(dir, "big.mp4")
        const a = new Uint8Array(9 * MB)
        for (let i = 0; i < a.length; i += 4096) { a[i] = (i / 4096) & 255; a[i + 1] = 7 }
        expect(magerie.fs.writeFileBuffer(src, a.buffer as ArrayBuffer).ok).toBe(true)
        expect(await doc.stageFileAsync("big.mp4", "importedImage", src)).toBe(true)
        return doc.locateAsset("big.mp4")!.hash
    }

    function videoNode(): GraphNode {
        return {
            id: "clip", type: "video", x: 40, y: 40, width: 240, height: 135, label: "Big",
            inputs: [], outputs: [{ id: "clip-out-video", name: "Video", type: "video" }],
            params: {
                assetRef: "assets/big.mp4", sourceGuid: "g-1", proxyKey: "", proxyEnabled: true, proxyHeight: 540,
                duration: 2, fps: 8, width: 64, height: 36, rotation: 0, hasAudio: false, codec: "avc1",
            },
        } as unknown as GraphNode
    }

    function mountBoard(handle: DocumentHandle, graph: Graph): void {
        mountTestHarness(
            <DocumentProvider handle={handle}>
                <NodeGraphWithProviders initialGraph={graph} onAction={a => actions.push(a)} />
            </DocumentProvider>,
        )
        magerie.flushLayout()
        advanceFrames(2)
    }

    function key(k: "c" | "v"): void {
        const code = k === "c" ? "KeyC" : "KeyV"
        magerie.injectKeyboardEvent("down", k, code, CMD)
        magerie.injectKeyboardEvent("up", k, code, CMD)
        flushAll()
        advanceFrames(2)
    }

    const addedNodes = () => actions.filter((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode").map(a => a.node)
    const refOf = (n: GraphNode) => String((n.params as { assetRef?: string }).assetRef)
    /** The most bytes one read on the main thread held since counting began. */
    const largestMainRead = () => magerie.blobstore!.countedIoForTests().largestRead

    // One copy serves both pastes, as a person might: here, then into the
    // next document. Each staged video is written several times over, and a
    // full run's writes hold a budget (#1158).
    test("Cmd+C of a Video node reads none of its video on the main thread; a paste into the same document copies nothing; one into another document, the source closed, holds the same bytes there, copied on a worker", async () => {
        const a = newDoc("a")
        const hash = await stageBigVideo(a)
        mountBoard(a, { nodes: [videoNode()], connections: [] })
        const before = a.document.assets.length
        expect(selectNode("clip")).toBe(true)
        magerie.blobstore!.countThreadIoForTests(true)
        key("c")
        expect(largestMainRead(), "bytes one main-thread read held at Cmd+C").toBeLessThan(2 * MB)

        // Into the same document: the same bytes, named again.
        actions = []
        key("v")
        const here = addedNodes()
        expect(here.length).toBe(1)
        expect(refOf(here[0])).toBe("assets/big.mp4")
        expect(a.document.assets.length, "no asset copied").toBe(before)
        expect(largestMainRead(), "bytes one main-thread read held, the paste here").toBeLessThan(2 * MB)

        // File > Open in place: the next document, the first one closed
        // without a save, so its staged video is gone with it.
        const b = newDoc("b")
        mountBoard(b, { nodes: [], connections: [] })
        a.close()
        actions = []
        key("v")
        await settle("the pasted Video node", () => { flushAll(); return addedNodes().length > 0 }, { budgetMs: 10000 })

        const there = addedNodes()
        expect(there.length).toBe(1)
        const at = b.locateAsset(refOf(there[0]))
        expect(at !== null, "the bytes are the new document's").toBe(true)
        expect(at!.hash, "the same bytes").toBe(hash)
        expect(largestMainRead(), "bytes one main-thread read held, copy and both pastes").toBeLessThan(2 * MB)
    })
})
