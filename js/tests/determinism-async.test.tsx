// Record Mode determinism, work that finishes later. At Record and in its replay, a later turn
// lands at another point: an edit made while a drop runs, a fetch that
// answers sooner. Neither the ids such work mints nor the order it writes in
// may depend on where.
//
// Real documents and boards; the same take salt twice, the late turn at two
// points.

import React from "react"
import { describe, test, expect, skip, afterEach, mountTestHarness, flushAll, fileDrop, advanceFrames, missing, stubNative, primaryModifier, click, settle, elementExists } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { DocumentProvider } from "../src/context"
import { createDocument, packageFromNodes, clearAssetCache } from "../src/document"
import { createGraphNode } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { GraphNode } from "../src/graph-model"
import { generateNodeId, generateGuid } from "../src/graph-model"
import { beginTake, endTake, newTakeSalt, setJobTurnSink, setJobTurnSource } from "../src/determinism"

/** A replay's source that holds turn `k` of every job until released. */
function holdTurn(k: number): () => void {
    let release = () => {}
    const held = new Promise<void>(r => { release = r })
    setJobTurnSource((_job, turn) => turn === k ? held : null)
    return release
}

/** Wall-time waits with a flush, until `done` or 8 s. */
async function until(done: () => boolean): Promise<void> {
    const start = Date.now()
    while (!done() && Date.now() - start < 8000) { await new Promise(r => setTimeout(r, 5)); flushAll() }
}

function writePng(path: string, shade: number): boolean {
    const gpu = magerie.gpu
    if (!gpu) return false
    const tex = gpu.createTextureFromRGBA(new Uint8Array(40 * 24 * 4).fill(shade), 40, 24)
    const ok = gpu.exportTexture(tex, path, "png", 100)
    gpu.releaseTexture(tex)
    return ok
}

/** What a take minted: the drop's nodes (id and asset) and an edit's ids. */
interface Minted { drop: string[]; edit: string[] }

/** Drop `files` on a fresh board in a take; the edit mints while the drop
 *  runs (`during`) or once it has landed. `inspect` runs after the drop,
 *  before the wait for its nodes. */
async function dropInTake(dir: string, files: string[], salt: string, during: boolean, inspect?: (added: GraphNode[]) => Promise<void>): Promise<Minted> {
    const created = createDocument(magerie.fs.join(dir, `board-${during ? "during" : "after"}.mage`), "board")
    if (!created.ok) throw new Error(created.error.message)
    const doc = created.value
    try {
        const added: GraphNode[] = []
        mountTestHarness(
            <DocumentProvider handle={doc}>
                <NodeGraphWithProviders
                    initialGraph={{ nodes: [], connections: [] }}
                    onAction={(a: NodeGraphAction) => { if (a.type === "addNodes") added.push(...(a as { nodes: GraphNode[] }).nodes) }}
                />
            </DocumentProvider>,
        )
        advanceFrames(3)
        beginTake(salt)
        const edit = () => [generateNodeId(), generateGuid()]
        expect(fileDrop("node-graph", files)).toBe(true)
        let editIds: string[] = []
        if (during) {
            // The liveness half: the drop is still running.
            expect(added.length).toBe(0)
            editIds = edit()
        }
        if (inspect) await inspect(added)
        await until(() => added.length >= files.length)
        expect(added.length).toBe(files.length)
        if (!during) editIds = edit()
        return { drop: added.map(n => `${n.id} ${String(n.params?.assetRef ?? "")}`), edit: editIds }
    } finally {
        endTake()
        doc.close()
    }
}

describe("Record Mode determinism: a file drop", () => {
    afterEach(() => {
        setJobTurnSink(null)
        setJobTurnSource(null)
        endTake()
    })

    test("takes a turn per file and one at its commit, and a replay's held commit turn holds the drop", async () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `determinism-drop-turns-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const files = [magerie.fs.join(dir, "one.png"), magerie.fs.join(dir, "two.png")]
        if (!files.every((f, i) => writePng(f, 70 + i * 80))) return skip(missing("gpu-png-export"))
        const turns: string[] = []
        setJobTurnSink((job, k) => turns.push(`${job.split("|").pop()} ${k}`))
        const release = holdTurn(files.length)
        await dropInTake(dir, files, newTakeSalt(), false, async (added) => {
            await until(() => turns.length === files.length + 1)
            await new Promise(r => setTimeout(r, 50))
            flushAll()
            // Every file made, the commit held at its turn.
            expect([turns, added.length]).toEqual([["drop#1 0", "drop#1 1", "drop#1 2"], 0])
            release()
        })
    })

    test("an edit made while a drop runs shifts neither the drop's ids nor its own", async () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `determinism-drop-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const files = [magerie.fs.join(dir, "first.png"), magerie.fs.join(dir, "second.png"), magerie.fs.join(dir, "third.png")]
        if (!files.every((f, i) => writePng(f, 60 + i * 60))) return skip(missing("gpu-png-export"))
        const salt = newTakeSalt()
        const after = await dropInTake(dir, files, salt, false)
        const during = await dropInTake(dir, files, salt, true)
        expect(during).toEqual(after)
    })
})

/** A paste of a package with two images whose pixels are fetched by hash,
 *  the fetches answered in `order`: the fills, in the order they were
 *  written, as the image's index and the asset ref it got. */
async function pasteInTake(dir: string, bytes: ArrayBuffer[], salt: string, order: number[], release?: () => void): Promise<string[]> {
    const created = createDocument(magerie.fs.join(dir, `paste-${order.join("")}.mage`), "board")
    if (!created.ok) throw new Error(created.error.message)
    const doc = created.value
    clearAssetCache()
    const hashes = bytes.map((_, i) => String(i + 1).repeat(64))
    const asked: { hash: number; cb: (r: { ok: boolean; status: number; data?: ArrayBuffer }) => void }[] = []
    const undo = stubNative(magerie.http, "request", (opts, cb) => {
        asked.push({ hash: hashes.findIndex(h => opts.url.endsWith(h)), cb })
    })
    try {
        const added: GraphNode[] = []
        const writes: string[] = []
        mountTestHarness(
            <DocumentProvider handle={doc}>
                <NodeGraphWithProviders
                    initialGraph={{ nodes: [], connections: [] }}
                    onAction={(a: NodeGraphAction) => {
                        if (a.type === "addNode") added.push((a as { node: GraphNode }).node)
                        if (a.type === "paramChange" && (a as { paramKey: string }).paramKey === "assetRef") {
                            const w = a as { nodeId: string; value: unknown }
                            writes.push(`${added.findIndex(n => n.id === w.nodeId)} ${String(w.value)}`)
                        }
                    }}
                />
            </DocumentProvider>,
        )
        advanceFrames(3)
        const images = bytes.map((_, i) => createGraphNode({ type: "image", id: `site-${i}`, x: i * 300, y: 0 }))
        const pkg = packageFromNodes({ nodes: images, connections: [], selectedNodeIds: new Set(images.map(n => n.id)), label: "two images" })
        pkg.nodes.forEach((n, i) => { (n.params as Record<string, unknown>).assetRef = { $asset: hashes[i] } })
        magerie.copyToClipboard(JSON.stringify(pkg))
        beginTake(salt)
        magerie.injectKeyboardEvent("down", "v", "KeyV", primaryModifier())
        magerie.injectKeyboardEvent("up", "v", "KeyV", primaryModifier())
        advanceFrames(2)
        // The liveness half: both images landed, both fetches wait.
        expect([added.length, asked.length]).toEqual([2, 2])
        for (const i of order) {
            const a = asked.find(q => q.hash === i)!
            a.cb({ ok: true, status: 200, data: bytes[i] })
            flushAll()
        }
        if (release) {
            // Both answered; the fills wait at their turns.
            expect(writes).toEqual([])
            release()
            await until(() => writes.length === bytes.length)
        }
        advanceFrames(2)
        return writes
    } finally {
        undo()
        endTake()
        doc.close()
        // The clipboard is the test process's: the next file finds it empty.
        magerie.copyToClipboard("")
    }
}

describe("Record Mode determinism: a pasted package's fetches", () => {
    afterEach(() => {
        setJobTurnSink(null)
        setJobTurnSource(null)
        endTake()
    })

    test("fetches that answer in another order fill the same assets in the same order", async () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `determinism-paste-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const files = [magerie.fs.join(dir, "a.png"), magerie.fs.join(dir, "b.png")]
        if (!files.every((f, i) => writePng(f, 80 + i * 90))) return skip(missing("gpu-png-export"))
        const bytes = files.map(f => {
            const r = magerie.fs.readFileBuffer(f)
            if (!r.ok) throw new Error(r.error.message)
            return r.value
        })
        const salt = newTakeSalt()
        const inOrder = await pasteInTake(dir, bytes, salt, [0, 1])
        expect(inOrder.length).toBe(2)
        expect(await pasteInTake(dir, bytes, salt, [1, 0])).toEqual(inOrder)
        // A replay that holds the fills' turns: none lands early, then all
        // in the package's order.
        expect(await pasteInTake(dir, bytes, salt, [1, 0], holdTurn(0))).toEqual(inOrder)
    })
})

describe("Record Mode determinism: a Video Proxy relink", () => {
    afterEach(() => {
        setJobTurnSource(null)
        endTake()
    })

    test("is one undo entry, written when the new file's probe answers, and at its turn in a replay", async () => {
        const vp = createGraphNode({ type: "videoProxy", id: "vp1", x: 60, y: 80 })
        vp.params = { ...vp.params, sourcePath: "/nonexistent/gone.mp4", sourceGuid: "guid-1" }
        const writes: string[] = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={{ nodes: [vp], connections: [] }}
                onAction={(a: NodeGraphAction) => {
                    if (a.type !== "paramChange") return
                    const w = a as { nodeId: string; paramKey: string; interim: boolean }
                    if (w.nodeId === "vp1") writes.push(`${w.paramKey}${w.interim ? "" : " |"}`)
                }}
            />,
        )
        await settle("the Relink button", () => elementExists("video-relink-vp1"))
        let answer: ((info: unknown) => void) | null = null
        stubNative(magerie.dialog, "showOpenDialog", ((_o: unknown, cb: (paths: string[]) => void) => cb(["/moved/here.mp4"])) as typeof magerie.dialog.showOpenDialog)
        stubNative(magerie.video, "probe", ((_path: string, cb: (info: unknown) => void) => { answer = cb }) as typeof magerie.video.probe)
        beginTake(newTakeSalt())
        const release = holdTurn(0)
        click("video-relink-vp1")
        // The liveness half: the dialog answered and the probe was asked.
        expect(answer !== null).toBe(true)
        // Nothing lands before the probe: an edit made meanwhile cannot split it.
        expect(writes).toEqual([])
        answer!({ duration: 4, fps: 24, width: 640, height: 360, rotation: 0, hasAudio: false, codec: "h264" })
        flushAll()
        // Nor before its turn.
        expect(writes).toEqual([])
        release()
        await until(() => writes.length > 0)
        expect(writes.filter(w => w.endsWith(" |")).length).toBe(1)
        expect(writes[writes.length - 1].endsWith(" |")).toBe(true)
        // What changed (an unchanged value writes nothing).
        expect(writes.map(w => w.replace(" |", "")).sort()).toEqual(["codec", "duration", "fps", "height", "sourcePath", "width"])
    })
})
