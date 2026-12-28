// An agent can easily put videos on the board too. import_images (and so
// `magerie import`) takes a video file too: a Video node holding the file
// inside the document, as a paste (Copy into Board), or with video: "link" a
// Video Proxy on the file, as the drop's Link to File. The same read jail as
// a picture, the same position and label. A video's web address (url)
// downloads and copies in, as Cmd+V of one.
//
// Real document, real clip on disk, real probe and copy-in on the worker.

import { describeIf, test, expect, beforeEach, afterEach, stubNative, settle, flushAll, repoPath } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"
import type { NodeGraphAction } from "../src/node-graph"
import { createDocument, embedFileAsync, embedFileToHandle, setAssetStagingDir, hasArchive } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { GraphNode } from "../src/graph-model"
import { hasNativeFS } from "../src/fs"

const videoReady = typeof magerie !== "undefined" && !!magerie.video?.isAvailable?.() && hasArchive() && hasNativeFS()

function copyFixture(to: string): number {
    const bytes = magerie.fs.readFileBuffer(repoPath("js/tests/fixtures/video/tiny.mp4"))
    if (!bytes.ok) throw new Error(bytes.error.message)
    const wrote = magerie.fs.writeFileBuffer(to, bytes.value)
    if (!wrote.ok) throw new Error(wrote.error.message)
    return bytes.value.byteLength
}

/** What useMCPServer wires (app/mcpAppRefs), on a real document. */
function refsFor(handle: DocumentHandle, dispatched: NodeGraphAction[]): MCPAppRefs {
    return {
        getGraph: () => ({ nodes: [], connections: [] }),
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (a) => dispatched.push(a),
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
        embedFile: (path: string) => embedFileToHandle(handle, path),
        embedFileAsync: (path: string) => embedFileAsync(handle, path),
        readAsset: (ref: string) => handle.readAsset(ref),
    }
}

type Item = { filePath?: string; url?: string; video?: "copy" | "link"; position?: { x: number; y: number }; label?: string }

async function importAll(refs: MCPAppRefs, images: Item[]) {
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const pending = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "import_images", arguments: { images } },
    } as JSONRPCRequest)
    // The copy-in and the probe finish on later frames: pump until the answer.
    let res: JSONRPCResponse | null = null
    void Promise.resolve(pending).then(r => { res = r as JSONRPCResponse })
    await settle("the import's answer", () => { flushAll(); return res !== null }, { budgetMs: 10000 })
    const r = res!.result as { isError?: boolean; content: Array<{ type: string; text?: string }>; structuredContent?: { imported: number; total: number; results: Array<{ nodeId: string | null; error?: string }> } }
    return { isError: r.isError === true, text: r.content.map(c => c.text ?? "").join("\n"), facts: r.structuredContent }
}

const added = (d: NodeGraphAction[]) => d.filter((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode").map(a => a.node as GraphNode)

describeIf(videoReady, "import_images: an agent puts a video on the board", () => {
    let dir = ""
    let doc: DocumentHandle | null = null

    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.tempDir, `mcp-import-video-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.fs.mkdir(magerie.fs.join(dir, "session"), true)
        setAssetStagingDir(magerie.fs.join(dir, "session"))
        const created = createDocument(magerie.fs.join(dir, "board.mage"), "board")
        if (!created.ok) throw new Error(created.error.message)
        doc = created.value
    })

    afterEach(() => {
        doc?.close()
        doc = null
        setAssetStagingDir(null)
        if (magerie.fs.exists(dir)) magerie.fs.deleteRecursive(dir)
    })

    test("a video file becomes a Video node holding the file, where and as it was asked", async () => {
        const src = magerie.fs.join(dir, "Drone Shot.mp4")
        const size = copyFixture(src)
        const dispatched: NodeGraphAction[] = []
        const out = await importAll(refsFor(doc!, dispatched), [{ filePath: src, position: { x: 120, y: -40 } }])
        expect(out.isError, out.text).toBe(false)
        expect(out.facts?.imported).toBe(1)
        const nodes = added(dispatched)
        expect(nodes.map(n => [n.type, n.label, n.x, n.y])).toEqual([["video", "Drone Shot", 120, -40]])
        expect(out.facts?.results[0].nodeId).toBe(nodes[0].id)
        const p = nodes[0].params as { assetRef?: string; width?: number; sourceGuid?: string }
        expect(String(p.assetRef).startsWith("assets/"), "held inside the document, not a path").toBe(true)
        expect(doc!.readAsset(String(p.assetRef))?.byteLength).toBe(size)
        expect((p.width ?? 0) > 0 && typeof p.sourceGuid === "string").toBe(true)
        // The board keeps it with the file gone.
        magerie.fs.delete(src)
        expect(doc!.readAsset(String(p.assetRef))?.byteLength).toBe(size)
    })

    test("video: \"link\" makes a Video Proxy on the file, as the drop's Link to File; a label names it", async () => {
        const src = magerie.fs.join(dir, "Harbour.mov")
        copyFixture(src)
        const dispatched: NodeGraphAction[] = []
        const out = await importAll(refsFor(doc!, dispatched), [{ filePath: src, video: "link", label: "Dawn" }])
        expect(out.isError, out.text).toBe(false)
        const nodes = added(dispatched)
        expect(nodes.map(n => [n.type, n.label])).toEqual([["videoProxy", "Dawn"]])
        const p = nodes[0].params as { sourcePath?: string; assetRef?: string }
        expect(p.sourcePath).toBe(src)
        expect(p.assetRef === undefined || p.assetRef === "").toBe(true)
    })

    test("pictures and videos in one call land in order", async () => {
        const clip = magerie.fs.join(dir, "clip.m4v")
        copyFixture(clip)
        const gpu = magerie.gpu
        const png = magerie.fs.join(dir, "still.png")
        const tex = gpu ? gpu.createTextureFromRGBA(new Uint8Array(8 * 8 * 4).fill(200), 8, 8) : null
        const wrotePng = gpu && tex ? gpu.exportTexture(tex, png, "png", 100) : false
        if (gpu && tex) gpu.releaseTexture(tex)
        const dispatched: NodeGraphAction[] = []
        const out = await importAll(refsFor(doc!, dispatched), wrotePng ? [{ filePath: png }, { filePath: clip }] : [{ filePath: clip }])
        expect(out.isError, out.text).toBe(false)
        expect(added(dispatched).map(n => n.type)).toEqual(wrotePng ? ["image", "video"] : ["video"])
    })

    test("the read jail refuses a video where it refuses a picture, and says the same", async () => {
        const hidden = magerie.fs.join(dir, ".secret")
        magerie.fs.mkdir(hidden, true)
        copyFixture(magerie.fs.join(hidden, "h.mp4"))
        const cases: Array<[string, string]> = [
            [magerie.fs.join(hidden, "h.png"), magerie.fs.join(hidden, "h.mp4")],
            ["relative/clip.png", "relative/clip.mp4"],
            ["/etc/clip.png", "/etc/clip.mp4"],
            [magerie.fs.join(dir, "gone.png"), magerie.fs.join(dir, "gone.mp4")],
        ]
        for (const [picture, video] of cases) {
            const dispatched: NodeGraphAction[] = []
            const pic = await importAll(refsFor(doc!, dispatched), [{ filePath: picture }])
            const vid = await importAll(refsFor(doc!, dispatched), [{ filePath: video }, { filePath: video, video: "link" }])
            expect(pic.isError && vid.isError, video).toBe(true)
            expect(added(dispatched), `${video}: nothing lands`).toHaveLength(0)
            const why = (text: string, path: string) => text.split("\n").find(l => l.trimStart().startsWith(path))?.slice(path.length + 2).replace(/\.(png|mp4)\b/g, ".x") ?? ""
            expect(why(vid.text, video), `${video}: the picture's reason`).toBe(why(pic.text, picture))
            expect(vid.facts?.results.every(r => r.nodeId === null && (r.error ?? "") !== "")).toBe(true)
        }
    })

    test("a file named as a video that is not one makes no node and says so", async () => {
        const fake = magerie.fs.join(dir, "notes.mp4")
        magerie.fs.writeFile(fake, "not a video")
        const dispatched: NodeGraphAction[] = []
        const out = await importAll(refsFor(doc!, dispatched), [{ filePath: fake }])
        expect(out.isError).toBe(true)
        expect(out.text).toContain("notes.mp4")
        expect(added(dispatched)).toHaveLength(0)
    })

    test("a video's web address downloads and copies in, and the download is not left behind", async () => {
        let dest = ""
        stubNative(magerie.http, "download", (opts: { url: string; destPath: string }, cb: { onComplete: (r: { ok: boolean; status: number; bytesWritten: number }) => void }) => {
            dest = opts.destPath
            const n = copyFixture(opts.destPath)
            setTimeout(() => cb.onComplete({ ok: true, status: 200, bytesWritten: n }), 1)
            return { cancel() {} }
        })
        const dispatched: NodeGraphAction[] = []
        const out = await importAll(refsFor(doc!, dispatched), [{ url: "https://cdn.example.com/clips/Harbour%20Dawn.mp4" }])
        expect(out.isError, out.text).toBe(false)
        const nodes = added(dispatched)
        expect(nodes.map(n => [n.type, n.label])).toEqual([["video", "Harbour Dawn"]])
        expect(String((nodes[0].params as { assetRef?: string }).assetRef).startsWith("assets/")).toBe(true)
        expect(dest !== "" && !magerie.fs.exists(dest), "the temporary download is removed").toBe(true)
    })

    test("an address can only be copied in: link names why, and nothing is downloaded", async () => {
        let asked = 0
        stubNative(magerie.http, "download", () => { asked++; return { cancel() {} } })
        const dispatched: NodeGraphAction[] = []
        const out = await importAll(refsFor(doc!, dispatched), [{ url: "https://cdn.example.com/a.mp4", video: "link" }, { url: "file:///Users/x/a.mp4" }])
        expect(out.isError).toBe(true)
        expect(asked).toBe(0)
        expect(added(dispatched)).toHaveLength(0)
        expect(out.facts?.results.every(r => (r.error ?? "") !== "")).toBe(true)
    })
})
