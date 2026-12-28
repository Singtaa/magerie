// A board baked whole and adopted (adoptBakedBoard: a dev reload's hand-off,
// #1028, and crash recovery's Restore) brings back each Mesh node's mesh and
// each Spreadsheet's workbook, as opening the file does. The adoption once
// skipped both: after a reload every Mesh node was a new Cube and the next
// save wrote the Cube over the work (found by the golden path's step 1c).

import { describeIf, test, expect, afterEach } from "./framework"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { adoptBakedBoard, writeRecoveryArchive } from "../src/app"
import { hasArchive } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { hasNativeFS } from "../src/fs"
import { listSkeletonTemplates, meshForNode, peekMeshForNode, releaseAllMeshes, skeletonForNode } from "../src/mesh"
import { sheetForNode, releaseAllSheets } from "../src/spreadsheet"

type AdoptBakedBoardActions = Parameters<typeof adoptBakedBoard>[1]

const MESH = "rec-mesh-1"
const SHEET = "rec-sheet-1"
const SKELETON = "rec-skeleton-1"

describeIf(hasArchive() && hasNativeFS(), "a baked board adopted keeps its meshes and workbooks", () => {
    const handles: DocumentHandle[] = []
    const dirs: string[] = []
    afterEach(() => {
        releaseAllMeshes()
        releaseAllSheets()
        for (const h of handles.splice(0)) h.close()
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function folder(): string {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-mesh-recovery-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.fs.mkdir(dir, true)
        dirs.push(dir)
        return dir
    }

    const board = (): Graph => ({
        nodes: [
            createGraphNode({ type: "mesh", id: MESH, x: 0, y: 0, label: "Tower" }),
            createGraphNode({ type: "spreadsheet", id: SHEET, x: 400, y: 0, label: "Sheet" }),
        ],
        connections: [],
    }) as unknown as Graph

    /** What a reload's old script bakes as it ends (App's onBeforeReload). */
    function bake(dir: string, graph: Graph): string {
        const path = magerie.fs.join(dir, "reload.mage")
        const built = writeRecoveryArchive(path, {
            name: "Board", graph, position: {},
            paint: { getInstanceState: () => undefined, getInstanceStateKeys: () => [], options: { freshDocument: true } },
        })
        if (!built.ok) throw new Error(built.error.message)
        return path
    }

    /** The next script's adoption, with App's actions reduced to records. */
    function adopt(archivePath: string, dir: string): { graph: Graph | null } {
        const got: { graph: Graph | null } = { graph: null }
        const none = () => {}
        const actions: AdoptBakedBoardActions = {
            draftsDir: () => dir,
            setDocumentHandle: (h) => { handles.push(h) },
            updateGraphRef: (g) => { got.graph = g },
            setDocumentName: none, setFilePath: none, setIsDirty: none, setInitialView: none, openSubgraphPath: none,
            bumpDocumentKey: none, purgeRemovedInstanceStates: none, setPipelineGraph: none, restoreCanvasData: none,
            setInitialBrushSlotIds: none, seedActionBar: none,
        }
        const adopted = adoptBakedBoard({ archivePath, filePath: null, isDirty: true }, actions)
        expect(adopted === null ? "not adopted" : "adopted").toBe("adopted")
        return got
    }

    test("a reload's hand-off: the Torus comes back a Torus, the workbook its cells", () => {
        const dir = folder()
        const meshId = meshForNode(MESH)!
        magerie.mesh!.apply(meshId, { op: "primitive", shape: "torus" })
        const hash = magerie.mesh!.info(meshId)!.hash
        const sheetId = sheetForNode(SHEET)!
        magerie.sheet!.setInput(sheetId, 0, 1, 1, "Height")
        const archive = bake(dir, board())
        // The old script's teardown frees every native store it held.
        releaseAllMeshes()
        releaseAllSheets()

        const got = adopt(archive, dir)
        // Liveness: the board came back with both nodes.
        expect(got.graph?.nodes.map(n => n.id).sort()).toEqual([MESH, SHEET].sort())
        // Parked, not loaded: nothing is read until the node's first use.
        expect(peekMeshForNode(MESH)).toBe(undefined)
        const back = magerie.mesh!.info(meshForNode(MESH)!)!
        expect(`${back.faces} ${back.origin.kind} ${back.hash === hash ? "same" : back.hash}`).toBe("288 primitive same")
        expect(back.origin).toMatchObject({ shape: "torus" })
        expect(magerie.sheet!.content(sheetForNode(SHEET)!, 0, 1, 1)).toBe("Height")
    })

    test("a Skeleton node's joints come back, ids and all, not an empty skeleton", () => {
        const dir = folder()
        const graph = { nodes: [createGraphNode({ type: "skeleton", id: SKELETON, x: 0, y: 0, label: "Rig" })], connections: [] } as unknown as Graph
        const id = skeletonForNode(SKELETON)!
        magerie.mesh!.apply(id, { op: "skeletonTemplate", joints: listSkeletonTemplates().find(t => t.id === "humanoid")!.joints })
        const saved = JSON.stringify(magerie.mesh!.info(id)!.skeleton)
        const archive = bake(dir, graph)
        releaseAllMeshes()
        const got = adopt(archive, dir)
        expect(got.graph?.nodes.map(n => n.id)).toEqual([SKELETON])
        expect(JSON.stringify(magerie.mesh!.info(skeletonForNode(SKELETON)!)!.skeleton)).toBe(saved)
    })

    test("same-id nodes keep nothing of the board before: what the archive has, or a new Cube", () => {
        const dir = folder()
        // The archive's board has a Mesh node that was never shown: no mesh asset.
        const archive = bake(dir, board())
        // A mesh still held under the same id (the board before) must not leak in.
        const before = meshForNode(MESH)!
        magerie.mesh!.apply(before, { op: "primitive", shape: "cone" })
        adopt(archive, dir)
        const back = magerie.mesh!.info(meshForNode(MESH)!)!
        expect(`${back.faces} ${back.origin.kind === "primitive" ? back.origin.shape : back.origin.kind}`).toBe("6 cube")
    })
})
