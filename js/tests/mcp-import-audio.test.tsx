// Agents put audio on the board as they put video. import_images (and so
// `magerie import`) takes an .mp3, .m4a, .wav or .aac as an Audio node
// holding the file inside the document, as a drop embeds it; audio is never
// linked. The same read jail as a picture, the same position and label. An
// audio file's web address (url) downloads and copies in, as a video's does.
//
// Real document, real sound on disk, real probe and copy-in on the worker.

import { describeIf, test, expect, beforeEach, afterEach, stubNative, settle, flushAll, repoPath } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"
import type { NodeGraphAction } from "../src/node-graph"
import { createDocument, embedFileAsync, embedFileToHandle, setAssetStagingDir, hasArchive } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { Graph, GraphNode } from "../src/graph-model"
import { hasNativeFS } from "../src/fs"

const audioReady = typeof magerie !== "undefined" && !!magerie.video?.isAvailable?.() && hasArchive() && hasNativeFS()

function copyFixture(name: string, to: string): number {
    const bytes = magerie.fs.readFileBuffer(repoPath(`js/tests/fixtures/video/${name}`))
    if (!bytes.ok) throw new Error(bytes.error.message)
    const wrote = magerie.fs.writeFileBuffer(to, bytes.value)
    if (!wrote.ok) throw new Error(wrote.error.message)
    return bytes.value.byteLength
}

/** What useMCPServer wires (app/mcpAppRefs), on a real document. `copied`
 *  gets each path handed to the copy-in: embedFileAsync keeps it as the
 *  asset's original path, whose name an Audio node's body shows. */
function refsFor(handle: DocumentHandle, dispatched: NodeGraphAction[], copied: string[] = [], graph: Graph = { nodes: [], connections: [] }): MCPAppRefs {
    return {
        getGraph: () => graph,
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
        embedFileAsync: (path: string) => { copied.push(path); return embedFileAsync(handle, path) },
        readAsset: (ref: string) => handle.readAsset(ref),
    }
}

type Item = { filePath?: string; url?: string; video?: "copy" | "link"; position?: { x: number; y: number }; label?: string; beside?: string }

async function importAll(refs: MCPAppRefs, images: Item[]) {
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const pending = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "import_images", arguments: { images } },
    } as JSONRPCRequest)
    // The probe and the copy-in finish on later frames: pump until the answer.
    let res: JSONRPCResponse | null = null
    void Promise.resolve(pending).then(r => { res = r as JSONRPCResponse })
    await settle("the import's answer", () => { flushAll(); return res !== null }, { budgetMs: 10000 })
    const r = res!.result as { isError?: boolean; content: Array<{ type: string; text?: string }>; structuredContent?: { imported: number; total: number; results: Array<{ nodeId: string | null; error?: string }> } }
    return { isError: r.isError === true, text: r.content.map(c => c.text ?? "").join("\n"), facts: r.structuredContent }
}

const added = (d: NodeGraphAction[]) => d.filter((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode").map(a => a.node as GraphNode)

type AudioParams = { assetRef?: string; sourceGuid?: string; duration?: number; codec?: string }

describeIf(audioReady, "import_images: an agent puts audio on the board", () => {
    let dir = ""
    let doc: DocumentHandle | null = null

    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.tempDir, `mcp-import-audio-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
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

    test("an audio file becomes an Audio node holding the file, where and as it was asked", async () => {
        const src = magerie.fs.join(dir, "Morning Birds.m4a")
        const size = copyFixture("tiny-tone.m4a", src)
        const dispatched: NodeGraphAction[] = []
        const out = await importAll(refsFor(doc!, dispatched), [{ filePath: src, position: { x: 120, y: -40 } }])
        expect(out.isError, out.text).toBe(false)
        expect(out.facts?.imported).toBe(1)
        const nodes = added(dispatched)
        expect(nodes.map(n => [n.type, n.label, n.x, n.y])).toEqual([["audioSource", "Morning Birds", 120, -40]])
        expect(out.facts?.results[0].nodeId).toBe(nodes[0].id)
        const p = nodes[0].params as AudioParams
        expect(String(p.assetRef).startsWith("assets/"), "held inside the document, not a path").toBe(true)
        expect(doc!.readAsset(String(p.assetRef))?.byteLength).toBe(size)
        expect((p.duration ?? 0) > 0, "the probe's length, so the node sounds").toBe(true)
        expect(typeof p.sourceGuid === "string" && p.sourceGuid !== "" && typeof p.codec === "string").toBe(true)
        // The board keeps it with the file gone.
        magerie.fs.delete(src)
        expect(doc!.readAsset(String(p.assetRef))?.byteLength).toBe(size)
    })

    test("a .wav with a label, a video and a sound in one call land in order", async () => {
        const wav = magerie.fs.join(dir, "sweep.WAV")
        copyFixture("sweep-44k.wav", wav)
        const clip = magerie.fs.join(dir, "clip.mp4")
        copyFixture("tiny.mp4", clip)
        const dispatched: NodeGraphAction[] = []
        const out = await importAll(refsFor(doc!, dispatched), [{ filePath: clip }, { filePath: wav, label: "Sweep" }])
        expect(out.isError, out.text).toBe(false)
        expect(added(dispatched).map(n => [n.type, n.label])).toEqual([["video", "clip"], ["audioSource", "Sweep"]])
    })

    test("a sound lands beside the node it answers, under its own label; an unknown node is refused before any copy", async () => {
        // Voice Notes: an agent's answer goes right of the node the note
        // named (`magerie import <file> --beside <node> --label <words>`).
        const src = magerie.fs.join(dir, "take 2.m4a")
        copyFixture("tiny-tone.m4a", src)
        const flowers = { id: "flowers-1", type: "image", label: "Flowers", x: 300, y: 120, width: 240, height: 180, params: {} } as unknown as GraphNode
        const graph: Graph = { nodes: [flowers], connections: [] }
        const dispatched: NodeGraphAction[] = []
        const copied: string[] = []
        const out = await importAll(refsFor(doc!, dispatched, copied, graph), [{ filePath: src, beside: "flowers", label: "Flowers: the hum" }])
        expect(out.isError, out.text).toBe(false)
        const nodes = added(dispatched)
        expect(nodes.map(n => [n.type, n.label])).toEqual([["audioSource", "Flowers: the hum"]])
        expect(nodes[0].x, "right of the node it answers").toBeGreaterThan(flowers.x + flowers.width!)
        expect(nodes[0].y, "level with its top").toBe(flowers.y)

        const refused = await importAll(refsFor(doc!, dispatched, copied, graph), [{ filePath: src, beside: "Rocks" }])
        expect(refused.isError).toBe(true)
        expect(refused.text).toContain('no node named "Rocks"')
        expect(added(dispatched).length, "nothing more lands").toBe(1)
        expect(copied.length, "and nothing more is copied in").toBe(1)
    })

    test("audio is always copied in: video \"link\" on a sound is refused and nothing lands", async () => {
        const src = magerie.fs.join(dir, "tone.m4a")
        copyFixture("tiny-tone.m4a", src)
        const dispatched: NodeGraphAction[] = []
        const out = await importAll(refsFor(doc!, dispatched), [{ filePath: src, video: "link" }])
        expect(out.isError).toBe(true)
        expect(out.text).toContain("tone.m4a")
        expect(added(dispatched)).toHaveLength(0)
    })

    test("the read jail refuses a sound where it refuses a picture, and says the same", async () => {
        const hidden = magerie.fs.join(dir, ".secret")
        magerie.fs.mkdir(hidden, true)
        copyFixture("tiny-tone.m4a", magerie.fs.join(hidden, "h.m4a"))
        const cases: Array<[string, string]> = [
            [magerie.fs.join(hidden, "h.png"), magerie.fs.join(hidden, "h.m4a")],
            ["relative/tone.png", "relative/tone.m4a"],
            ["/etc/tone.png", "/etc/tone.m4a"],
            [magerie.fs.join(dir, "gone.png"), magerie.fs.join(dir, "gone.m4a")],
        ]
        for (const [picture, sound] of cases) {
            const dispatched: NodeGraphAction[] = []
            const pic = await importAll(refsFor(doc!, dispatched), [{ filePath: picture }])
            const snd = await importAll(refsFor(doc!, dispatched), [{ filePath: sound }])
            expect(pic.isError && snd.isError, sound).toBe(true)
            expect(added(dispatched), `${sound}: nothing lands`).toHaveLength(0)
            const why = (text: string, path: string) => text.split("\n").find(l => l.trimStart().startsWith(path))?.slice(path.length + 2).replace(/\.(png|m4a)\b/g, ".x") ?? ""
            expect(why(snd.text, sound), `${sound}: the picture's reason`).toBe(why(pic.text, picture))
        }
    })

    test("a file named as a sound that is not one makes no node and says so", async () => {
        const fake = magerie.fs.join(dir, "notes.mp3")
        magerie.fs.writeFile(fake, "not a sound")
        const dispatched: NodeGraphAction[] = []
        const out = await importAll(refsFor(doc!, dispatched), [{ filePath: fake }])
        expect(out.isError).toBe(true)
        expect(out.text).toContain("notes.mp3")
        expect(added(dispatched)).toHaveLength(0)
    })

    test("an audio file's web address downloads and copies in as an Audio node named for the address, and the download is not left behind", async () => {
        let dest = ""
        stubNative(magerie.http, "download", (opts: { url: string; destPath: string }, cb: { onComplete: (r: { ok: boolean; status: number; bytesWritten: number }) => void }) => {
            dest = opts.destPath
            const n = copyFixture("tiny-tone.m4a", opts.destPath)
            setTimeout(() => cb.onComplete({ ok: true, status: 200, bytesWritten: n }), 1)
            return { cancel() {} }
        })
        const dispatched: NodeGraphAction[] = []
        const copied: string[] = []
        const out = await importAll(refsFor(doc!, dispatched, copied), [{ url: "https://cdn.example.com/sounds/Morning%20Birds.m4a?dl=1" }])
        expect(out.isError, out.text).toBe(false)
        const nodes = added(dispatched)
        expect(nodes.map(n => [n.type, n.label])).toEqual([["audioSource", "Morning Birds"]])
        const p = nodes[0].params as AudioParams
        expect(String(p.assetRef).startsWith("assets/")).toBe(true)
        expect((p.duration ?? 0) > 0).toBe(true)
        // The node's body shows the name the asset was copied from: the
        // address's file, never the temporary download's (the built app
        // showed "paste-<guid>").
        expect(copied.map(path => magerie.fs.basename(path)), "the file copied in, the asset's original name").toEqual(["Morning Birds.m4a"])
        expect(copied[0]).toBe(dest)
        expect(dest !== "" && !magerie.fs.exists(dest), "the temporary download is removed").toBe(true)
        expect(magerie.fs.exists(magerie.fs.dirname(dest)), "and its folder").toBe(false)
    })
})
