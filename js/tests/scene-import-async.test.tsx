// A .glb's scene imported on a worker (magerie.scene.importGlbAsync, the
// drop's path): the board keeps drawing frames while the file is read and
// the view's surfaces and pictures are made, the scene takes the result on
// the main thread, a cancel leaves the scene as it was, and the Scene node's
// body shows the import's progress with a Cancel. The file is the made full
// tile (test-helpers/madeTileGlb.ts): the real tile is never a fixture.

import React from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, fileDrop, settle, click, expectElement, getText, auditLayout } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { NodeGraphAction } from "../src/node-graph/types"
import { peekSceneForNode, releaseAllScenes, sceneImportState } from "../src/scene"
import { releaseAllMeshes } from "../src/mesh"
import { View } from "magerie-react"
import type { SceneImportResult, SceneImportProgress, MeshViewElement } from "../src/magerie"
import { madeTileGlb } from "./test-helpers/madeTileGlb"

const HAS_SCENE = magerie.scene !== undefined && typeof magerie.scene.importGlbAsync === "function" && !!magerie.gpu
const HAS_DROP = HAS_SCENE && typeof magerie.injectFileDrop === "function"

let fullCache: ArrayBuffer | null = null
// The full tile: big enough (about 1 M triangles, 2.6 k placements) that its
// import spans many frames.
const full = () => (fullCache ??= madeTileGlb({ full: true, pictureSize: 64 }).bytes)

// Every scene a test makes, so its afterEach can release it: releaseAllScenes
// frees only the directory's node scenes. One holding the full tile is about
// 400 MB of heap and 130-280 MB of GPU (#1278).
const made: string[] = []
function newScene(): string {
    const id = magerie.scene!.create()!
    made.push(id)
    return id
}
// Scenes live before the file's first test, and the most seen after a test.
let atStart = -1, most = 0

let counter = 0
function filePath(name: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `scene import ${Date.now()}-${counter++}`)
    magerie.fs.mkdir(dir, true)
    const path = magerie.fs.join(dir, name)
    const w = magerie.fs.writeFileBuffer(path, full())
    if (!w.ok) throw new Error(`fixture write failed: ${w.error.message}`)
    return path
}

type AddNodes = Extract<NodeGraphAction, { type: "addNodes" }>
const addNodesOf = (log: NodeGraphAction[]): AddNodes[] => log.filter((a): a is AddNodes => a.type === "addNodes")

describeIf(HAS_SCENE, "a scene imported on a worker", () => {
    beforeEach(() => {
        if (atStart >= 0) return
        // An earlier file's node scenes go first: this file's own afterEach
        // frees them, so they would count here and not at the end (#1328).
        mountTestHarness(null)
        releaseAllScenes()
        atStart = magerie.scene!.count()
    })
    afterEach(() => {
        mountTestHarness(null)
        most = Math.max(most, magerie.scene!.count())
        for (const id of made.splice(0)) magerie.scene!.release(id)
        releaseAllScenes()
    })

    test("frames keep coming while it runs, and the scene takes the file when it is done", async () => {
        const id = newScene()
        mountTestHarness(
            <View style={{ width: 640, height: 400 }}>
                <magerie-mesh-view testID="import-view" sceneId={id} style={{ width: 640, height: 400 }} />
            </View>,
        )
        let result: SceneImportResult | null = null
        const progress: SceneImportProgress[] = []
        const number = magerie.scene!.importGlbAsync(id, full(), r => { result = r })
        expect(number).toBeGreaterThan(0)
        // Nothing lands inside the call: the scene is as it was.
        expect(magerie.scene!.info(id)!.objects).toBe(0)
        let frames = 0, slowest = 0, landing = -1
        const times: number[] = []
        await settle("the import", () => {
            const p = magerie.scene!.importProgress(number)
            if (p) progress.push(p)
            const landed = result !== null
            const t0 = Date.now()
            magerie.forceRender()
            const ms = Date.now() - t0
            slowest = Math.max(slowest, ms)
            times.push(ms)
            if (landed && landing < 0) landing = ms
            frames++
            return result !== null
        }, { budgetMs: 20000 })
        const r = result as SceneImportResult | null
        if (r === null || !("facts" in r)) throw new Error(`no facts: ${JSON.stringify(r)}`)
        expect(r.facts.placedTriangles).toBeGreaterThan(500000)
        expect(magerie.scene!.info(id)!.objects).toBe(r.facts.objects)
        // The board drew while the worker read and built: many frames, each short.
        expect(frames).toBeGreaterThan(5)
        expect(progress.some(p => p.phase === "reading")).toBe(true)
        expect(progress.some(p => p.phase === "building")).toBe(true)
        // The frame after the landing drew the view: it only uploads what the worker made.
        if (landing < 0) {
            const t0 = Date.now()
            magerie.forceRender()
            landing = Date.now() - t0
        }
        const scene = (magerie.findElementByTestId("import-view") as unknown as MeshViewElement).viewState()?.scene
        expect((scene?.triangles ?? 0) > 0).toBe(true)
        const median = times.slice().sort((a, b) => a - b)[Math.floor(times.length / 2)]
        console.log(`[scene-import-async] ${frames} frames while it ran: median ${median} ms, slowest ${slowest} ms; the landing frame ${landing} ms`)
        // Ceilings far above a quiet machine (median about 5 ms, landing tens
        // of ms) and far below a blocking import (seconds): a shared box's
        // load moves single frames, not the shape.
        expect(median).toBeLessThan(50)
        expect(landing).toBeLessThan(300)
        expect(slowest).toBeLessThan(1000)
        expect(magerie.scene!.importProgress(number)).toBeNull()
    })

    test("a cancel stops it and leaves the scene as it was", async () => {
        const id = newScene()
        let result: SceneImportResult | null = null
        const number = magerie.scene!.importGlbAsync(id, full(), r => { result = r })
        expect(magerie.scene!.cancelImport(number)).toBe(true)
        await settle("the cancel", () => result !== null, { budgetMs: 20000 })
        const r = result as SceneImportResult | null
        expect(r !== null && "cancelled" in r && r.cancelled).toBe(true)
        expect(magerie.scene!.info(id)!.objects).toBe(0)
        expect(magerie.scene!.cancelImport(number)).toBe(false)
    })

    test("a held scene's view is made on a worker: nothing drawn until it lands, then the same picture", async () => {
        const id = newScene()
        expect(magerie.scene!.importGlb(id, full())).not.toBeNull()
        let done: { ok: boolean; cancelled: boolean } | null = null
        const number = magerie.scene!.prepareAsync(id, r => { done = r })
        expect(number).toBeGreaterThan(0)
        // Meanwhile a render builds nothing on the main thread.
        const t0 = Date.now()
        expect(magerie.scene!.render(id, { width: 64, height: 64 })).toBeNull()
        expect(Date.now() - t0).toBeLessThan(100)
        await settle("the view made", () => done !== null, { budgetMs: 20000 })
        expect(done as { ok: boolean; cancelled: boolean } | null).toEqual({ ok: true, cancelled: false })
        const out = magerie.scene!.render(id, { width: 64, height: 64 })
        expect(out).not.toBeNull()
        if (out) magerie.gpu!.releaseTexture(out.textureId)
    })

    test("a file that does not read says why, not cancelled", async () => {
        const id = newScene()
        let result: SceneImportResult | null = null
        const number = magerie.scene!.importGlbAsync(id, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).buffer, r => { result = r })
        expect(number).toBeGreaterThan(0)
        await settle("the failure", () => result !== null)
        const r = result as SceneImportResult | null
        expect(r !== null && "error" in r && !r.cancelled && r.error.length > 0).toBe(true)
        expect(magerie.scene!.info(id)!.objects).toBe(0)
    })
})

describeIf(HAS_DROP, "a dropped place's import on its node", () => {
    afterEach(() => {
        mountTestHarness(null)
        releaseAllScenes()
        releaseAllMeshes()
    })

    test("the node shows the import's progress and a Cancel, then the scene", async () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a) => log.push(a)} />)
        expect(fileDrop("node-graph", [filePath("big tile.glb")])).toBe(true)
        await settle("an addNodes action", () => addNodesOf(log).length > 0)
        const node = addNodesOf(log)[0].nodes[0]
        expect(node.type).toBe("scene")
        await settle("the import shown", () => {
            try { return getText(`scene-import-line-${node.id}`).length > 0 } catch { return false }
        })
        expectElement(`scene-import-line-${node.id}`).toBeVisible()
        expectElement(`scene-import-line-${node.id}`).toMeetWCAG("AA")
        expectElement(`scene-import-line-${node.id}`).toBeInsideOf(`node-${node.id}`)
        expectElement(`scene-import-cancel-${node.id}`).toBeVisible()
        expectElement(`scene-import-cancel-${node.id}`).toBeInsideOf(`node-${node.id}`)
        expectElement(`scene-import-bar-${node.id}`).toBeInsideOf(`node-${node.id}`)
        expect(auditLayout(`scene-import-${node.id}`).filter(i => i.severity === "error")).toHaveLength(0)
        await settle("the scene", () => (magerie.scene!.info(peekSceneForNode(node.id)!)?.objects ?? 0) > 1000, { budgetMs: 20000 })
        await settle("the status gone, the preview drawn", () => {
            try { getText(`scene-import-line-${node.id}`); return false } catch { /* gone */ }
            try { return magerie.findElementByTestId(`scene-preview-${node.id}`) !== null } catch { return false }
        })
        expectElement(`scene-preview-${node.id}`).toBeVisible()
        // Opened: the pill's way back stands.
        expectElement(`scene-open-as-mesh-${node.id}`).toBeVisible()
    })

    test("Cancel on the node stops it; the node says so", async () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a) => log.push(a)} />)
        expect(fileDrop("node-graph", [filePath("big tile.glb")])).toBe(true)
        await settle("an addNodes action", () => addNodesOf(log).length > 0)
        const node = addNodesOf(log)[0].nodes[0]
        await settle("the Cancel", () => {
            try { return magerie.findElementByTestId(`scene-import-cancel-${node.id}`) !== null } catch { return false }
        })
        expect(sceneImportState(node.id)?.kind).toBe("running")
        click(`scene-import-cancel-${node.id}`)
        await settle("cancelled", () => sceneImportState(node.id)?.kind === "cancelled", { budgetMs: 20000 })
        await settle("the line says so", () => {
            try { return getText(`scene-import-line-${node.id}`) === "Import cancelled." } catch { return false }
        })
        expectElement(`scene-import-line-${node.id}`).toBeVisible()
        expect(magerie.scene!.info(peekSceneForNode(node.id)!)!.objects).toBe(0)
    })
})

// Last in the file (#1278): four scenes it made, two holding the full tile,
// outlived it and held about 860 MB of heap and 250 MB of GPU to the end of
// the run, with the cached tile's 25 MB beside them.
describeIf(HAS_SCENE, "the file leaves nothing behind", () => {
    test("no scene it made is still live, and the cached tile is dropped", () => {
        fullCache = null
        // Liveness: its tests made scenes, so the count can see one kept.
        expect(`scenes made: ${most > atStart && atStart >= 0}`).toBe("scenes made: true")
        expect(`scenes live: ${magerie.scene!.count()}`).toBe(`scenes live: ${atStart}`)
    })
})
