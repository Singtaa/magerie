// Record Mode, a take of an unsaved board: Record reads the board at the
// press and nothing heavy there. The graph is the press's; each painted
// layer's readback is queued behind the GPU work already submitted, so a
// stroke a moment later cannot reach it; the PNG encodes run off the main
// thread (the autosave's layer files, #317). The take records from the
// press while its board lands. Its file stands alone: the layers' bytes,
// the open document's staged pictures, all in it, so the take opens with
// the session's layer folder and staging store gone.

import { describe, test, expect, afterEach, settle } from "./framework"
import { createDocument, openDocumentForEdit, setAssetStagingDir } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { beginStandaloneArchive } from "../src/app"
import { setRecordHost, startTake, stopTake, getRecordState, openReplayWindow } from "../src/record"
import { _setTakesFolderForTests, _boardBakePendingForTests, _resetReplayForTests, setRecordState } from "../src/record/testing"
import { getNodeRegistry } from "../src/nodes"
import type { Graph } from "../src/graph-model"

const NODE = "img-take-board"
const LAYER = "layer-a"
const LAYER_ASSET = `canvas-${NODE}-${LAYER}.png`
const PICTURE = "take-picture"

const fs = () => magerie.fs
const rec = () => magerie.record!

interface World {
    instance: string
    layers: string
    staging: string
    draft: DocumentHandle
    graph: Graph
    canvasId: string
    layerId: string
    getState: <T>(nodeId: string, key: string) => T | undefined
    getStateKeys: (nodeId: string) => string[]
}

function paintDab(canvasId: string, layerId: string, x: number, color: { r: number; g: number; b: number }): void {
    const handle = magerie.canvas!.get(canvasId)!
    handle.beginStroke(layerId, { size: 10, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { ...color, a: 1 } })
    handle.dab(x, 16, 5, 1, 0)
    handle.commitStroke()
}

/** A 1x1 red PNG (smart-paste-e2e.test.tsx's). */
const RED_PIXEL_PNG = "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082"
function pngBytes(): ArrayBuffer {
    const bytes = new Uint8Array(RED_PIXEL_PNG.length / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(RED_PIXEL_PNG.slice(i * 2, i * 2 + 2), 16)
    return bytes.buffer
}

describe("Record Mode: an unsaved board's take", () => {
    const instances: string[] = []
    const canvases: string[] = []
    const drafts: DocumentHandle[] = []
    afterEach(() => {
        stopTake("call")
        rec()._finishEndingForTests!()
        setRecordHost(null)
        _setTakesFolderForTests(null)
        _resetReplayForTests()
        setRecordState({ lastTake: null, error: null })
        setAssetStagingDir(null)
        magerie.canvas!.setLayerFileFolder(null)
        for (const id of canvases.splice(0)) magerie.canvas!.release(id)
        for (const h of drafts.splice(0)) h.close()
        for (const d of instances.splice(0)) if (fs().exists(d)) fs().deleteRecursive(d)
    })

    /** A session (layer folder, staging store, a draft document) and an
     *  Image node with one painted layer and a staged picture. */
    function world(tag: string): World {
        const instance = fs().join(fs().tempDir, `magerie-take-board-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        instances.push(instance)
        const layers = fs().join(instance, "layers")
        const staging = fs().join(instance, "staging")
        fs().mkdir(staging, true)
        magerie.canvas!.setLayerFileFolder(layers)
        setAssetStagingDir(staging)
        const created = createDocument(fs().join(instance, "draft.mage"), "Board")
        if (!created.ok) throw new Error(created.error.message)
        const draft = created.value
        drafts.push(draft)
        expect(draft.stageAsset(PICTURE, "importedImage", pngBytes())).toBe(true)
        const canvas = magerie.canvas!.create(32, 32)!
        canvases.push(canvas.id)
        canvas.addLayer({ name: "A" })
        const layerId = canvas.listLayers()[0]
        paintDab(canvas.id, layerId, 8, { r: 1, g: 0, b: 0 })
        const state = new Map<string, unknown>([[`paintCanvasTextureId:${LAYER}`, canvas.layerTextureId(layerId)]])
        const graph = {
            nodes: [{
                id: NODE, type: "image", x: 0, y: 0, width: 256, height: 200, label: "Board",
                params: {
                    layers: [{ id: LAYER, name: LAYER, visible: true, opacity: 1, blendMode: "normal" }],
                    activeLayerId: LAYER,
                    picture: `assets/${PICTURE}`,
                },
            }],
            connections: [],
        } as unknown as Graph
        return {
            instance, layers, staging, draft, graph, canvasId: canvas.id, layerId,
            getState: <T,>(nid: string, key: string) => (nid === NODE ? state.get(key) : undefined) as T | undefined,
            getStateKeys: (nid: string) => (nid === NODE ? [...state.keys()] : []),
        }
    }

    function layerHash(w: World): string {
        const png = magerie.gpu!.encodeTextureToPng(w.getState<string>(NODE, `paintCanvasTextureId:${LAYER}`)!)
        if (!png) throw new Error("encodeTextureToPng failed")
        return magerie.crypto!.sha256(png)
    }

    function host(w: World) {
        setRecordHost({
            getBoard: () => ({ filePath: "", name: "Board", dirty: true }),
            bakeBoard: (path) => beginStandaloneArchive(path, {
                name: "Board",
                graph: w.graph,
                position: {},
                paint: { getInstanceState: w.getState, getInstanceStateKeys: w.getStateKeys },
                staged: w.draft,
            }, true),
            getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            getBoardState: () => ({ nodes: [], wireIds: [] }),
            snapNode: () => {},
            addNode: () => {},
            removeNode: () => {},
            restartBoard: async () => false,
        })
    }

    test("a stroke right after Record is not in the take's board, which opens with the session's files gone", async () => {
        const w = world("stroke")
        _setTakesFolderForTests(fs().join(w.instance, "takes"))
        host(w)
        const atPress = layerHash(w)
        expect(startTake("call")).toBe(true)
        // At once, before the board lands: a blue dab on the same layer.
        paintDab(w.canvasId, w.layerId, 24, { r: 0, g: 0, b: 1 })
        // Liveness: the layer changed after the press.
        expect(layerHash(w) !== atPress).toBe(true)
        // The take records while its board is written.
        expect(rec().isRecording()).toBe(true)
        await settle("the board lands", () => !_boardBakePendingForTests(), { pump: "wall", budgetMs: 10000 })
        stopTake("call")
        rec()._finishEndingForTests!()
        const take = getRecordState().lastTake!
        expect(take.complete).toBe(true)

        // Moved away, the session's layer folder, staging store and draft gone.
        const moved = fs().join(w.instance, "elsewhere", "Board take.mgr")
        fs().mkdir(fs().dirname(moved), true)
        expect(fs().rename(take.path, moved).ok).toBe(true)
        magerie.canvas!.setLayerFileFolder(null)
        setAssetStagingDir(null)
        for (const h of drafts.splice(0)) h.close()
        for (const gone of [w.layers, w.staging, fs().join(w.instance, "draft.mage")]) {
            if (fs().exists(gone)) fs().deleteRecursive(gone)
        }

        const opened = openDocumentForEdit(moved, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        try {
            const doc = opened.value
            // The layer as it was at the press, its bytes in the file.
            expect(doc.document.assets.find((a) => a.id === LAYER_ASSET)?.type).toBe("canvasData")
            const bytes = doc.readAsset(LAYER_ASSET)
            expect(bytes ? magerie.crypto!.sha256(bytes) : "missing").toBe(atPress)
            // The staged picture, its bytes copied in (not a stagedRef row
            // naming the session's staging file).
            expect(doc.document.assets.find((a) => a.id === PICTURE)?.type).toBe("importedImage")
            const picture = doc.readAsset(PICTURE)
            expect(picture ? magerie.crypto!.sha256(picture) : "missing").toBe(magerie.crypto!.sha256(pngBytes()))
        } finally {
            opened.value.close()
        }
        expect(openReplayWindow(moved, fs().join(w.instance, "replays")).ok).toBe(true)
    })

    test("Stop before the board lands still saves the whole take, once it lands", async () => {
        const w = world("stop")
        _setTakesFolderForTests(fs().join(w.instance, "takes"))
        host(w)
        expect(startTake("call")).toBe(true)
        stopTake("call")
        // Liveness: stopped with the board still on its way.
        expect(_boardBakePendingForTests()).toBe(true)
        await settle("the board lands", () => !_boardBakePendingForTests(), { pump: "wall", budgetMs: 10000 })
        rec()._finishEndingForTests!()
        const take = getRecordState().lastTake!
        expect(take.complete).toBe(true)
        expect(getRecordState().error).toBe(null)
        expect(openReplayWindow(take.path, fs().join(w.instance, "replays")).ok).toBe(true)
    })

    test("a quit before the board lands ends the take with no file, and says so", () => {
        const w = world("quit")
        _setTakesFolderForTests(fs().join(w.instance, "takes"))
        let polls = 0
        setRecordHost({
            getBoard: () => ({ filePath: "", name: "Board", dirty: true }),
            bakeBoard: () => ({ poll: () => { polls++; return "pending" } }),
            getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            getBoardState: () => ({ nodes: [], wireIds: [] }),
            snapNode: () => {},
            addNode: () => {},
            removeNode: () => {},
            restartBoard: async () => false,
        })
        expect(startTake("call")).toBe(true)
        const path = rec().status()!.path
        stopTake("call")
        // A quit finishes every ending at once (App's shutdown): the board
        // never came, so the writer gives it up.
        const result = rec()._finishEndingForTests!()
        expect(result?.path ?? "").toBe("")
        expect(getRecordState().error).toBe("Could not record: the take ended before its board was written")
        expect(getRecordState().lastTake).toBe(null)
        expect(fs().exists(path)).toBe(false)
        // Nothing polls the bake now.
        expect(_boardBakePendingForTests()).toBe(false)
        expect(polls).toBe(0)
    })

    test("a crash before the board lands leaves an empty reservation, which a later launch clears", () => {
        const w = world("crash")
        const takes = fs().join(w.instance, "takes")
        _setTakesFolderForTests(takes)
        setRecordHost({
            getBoard: () => ({ filePath: "", name: "Board", dirty: true }),
            bakeBoard: () => ({ poll: () => "pending" }),
            getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            getBoardState: () => ({ nodes: [], wireIds: [] }),
            snapNode: () => {},
            addNode: () => {},
            removeNode: () => {},
            restartBoard: async () => false,
        })
        expect(startTake("call")).toBe(true)
        const path = rec().status()!.path
        // The board's half-built file, as a kill mid-write leaves it.
        expect(fs().writeFile(`${path}.part`, "half").ok).toBe(true)
        // While its board is on its way, another instance's launch leaves
        // the reservation alone: its lock is held.
        expect(rec()._recoverAsAnotherInstanceForTests!(takes).length).toBe(0)
        expect(fs().exists(path)).toBe(true)
        rec()._abandonForTests!()
        const stat = fs().stat(path)
        expect(stat.ok && stat.value.size).toBe(0)
        // A crash leaves the lock's file, nobody holding it.
        expect(fs().exists(`${path}.lock`)).toBe(true)
        expect(rec().recover(takes).length).toBe(0)
        expect([fs().exists(path), fs().exists(`${path}.part`), fs().exists(`${path}.lock`)]).toEqual([false, false, false])
    })

    // Cold review finding 7: a crash after the bake's file landed and before
    // the take's tables were written left a board with no take in it, which
    // recovery skipped for good.
    test("a crash after the board lands and before the take's tables leaves a board no take started on, which a later launch clears", () => {
        const w = world("crash-landed")
        const takes = fs().join(w.instance, "takes")
        _setTakesFolderForTests(takes)
        setRecordHost({
            getBoard: () => ({ filePath: "", name: "Board", dirty: true }),
            bakeBoard: () => ({ poll: () => "pending" }),
            getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            getBoardState: () => ({ nodes: [], wireIds: [] }),
            snapNode: () => {},
            addNode: () => {},
            removeNode: () => {},
            restartBoard: async () => false,
        })
        expect(startTake("call")).toBe(true)
        const path = rec().status()!.path
        rec()._abandonForTests!()
        // The bake's rename landed: the whole board, no take tables.
        const store = magerie.blobstore!.create(path)!
        store.writeManifest(JSON.stringify({ name: "Board" }))
        store.close()
        const stat = fs().stat(path)
        expect(stat.ok && stat.value.size > 0).toBe(true)
        expect(rec().isTake(path)).toBe(false)
        expect(rec().recover(takes).length).toBe(0)
        expect([fs().exists(path), fs().exists(`${path}.lock`)]).toEqual([false, false])
    })

    test("a reservation no take started on is released with its lock, and only then", () => {
        const w = world("release")
        fs().mkdir(fs().join(w.instance, "takes"), true)
        const reserved = rec().reserve(fs().join(w.instance, "takes", "Board.mgr"))
        if (!reserved.ok) throw new Error(reserved.error)
        expect(fs().exists(`${reserved.path}.lock`)).toBe(true)
        // Held: another instance's launch leaves it.
        expect(rec()._recoverAsAnotherInstanceForTests!(fs().dirname(reserved.path)).length).toBe(0)
        expect(fs().exists(reserved.path)).toBe(true)
        expect(rec().release(reserved.path)).toBe(true)
        expect([fs().exists(reserved.path), fs().exists(`${reserved.path}.lock`)]).toEqual([false, false])
        // Released once; a path never reserved is not.
        expect(rec().release(reserved.path)).toBe(false)
    })

    test("a board that cannot be written ends the take with no file, and the panel says why", async () => {
        const w = world("fails")
        _setTakesFolderForTests(fs().join(w.instance, "takes"))
        let polls = 0
        setRecordHost({
            getBoard: () => ({ filePath: "", name: "Board", dirty: true }),
            bakeBoard: () => ({ poll: () => (++polls < 3 ? "pending" : { ok: false, error: "the disk refused the board" }) }),
            getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            getBoardState: () => ({ nodes: [], wireIds: [] }),
            snapNode: () => {},
            addNode: () => {},
            removeNode: () => {},
            restartBoard: async () => false,
        })
        expect(startTake("call")).toBe(true)
        const path = rec().status()!.path
        await settle("the take ends", () => !getRecordState().recording, { pump: "wall", budgetMs: 10000 })
        // Liveness: the bake was polled until it said how it ended.
        expect(polls).toBe(3)
        rec()._finishEndingForTests!()
        expect(getRecordState().error).toBe("Could not record: the disk refused the board")
        expect(getRecordState().lastTake).toBe(null)
        expect(fs().exists(path)).toBe(false)
    })
})
