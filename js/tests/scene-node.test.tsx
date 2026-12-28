// The Scene node (docs/design/3d-scene-node.md 4.1, 6.1, 10.1): a .glb of a
// place dropped on the board opens as a Scene node by the import rule, drawn
// in its body, its pill offering "Open as one Mesh"; its scene saves as
// `scene` assets (tables, each held mesh, each picture), an eye rewriting
// the tables only, and comes back on open. The file is the made tile
// (test-helpers/madeTileGlb.ts): the real tile is never a fixture.

import React from "react"
import { describe, describeIf, test, expect, afterEach, mountTestHarness, fileDrop, settle, click, expectElement, getRect } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { NodeGraphAction } from "../src/node-graph/types"
import { createGraphNode } from "../src/node-graph"
import { sceneNodeBaker, restoreScenes } from "../src/app"
import { createDocument, openDocumentForEdit, sceneAssetId, sceneSourceAssetId, parseSceneAssetId, CURRENT_SCHEMA_VERSION } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { sceneForNode, peekSceneForNode, liveSceneForNode, releaseAllScenes, importGlbToNode, copySceneToNode, hasUnloadableScene, setSceneObjectShown } from "../src/scene"
import { peekMeshForNode, releaseAllMeshes } from "../src/mesh"
import { madeTileGlb } from "./test-helpers/madeTileGlb"

const HAS_DROP = typeof magerie.injectFileDrop === "function" && magerie.scene !== undefined

let tileCache: ReturnType<typeof madeTileGlb> | null = null
const tile = () => (tileCache ??= madeTileGlb({ pictureSize: 16 }))

let counter = 0
function tilePath(name: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `scene drop ${Date.now()}-${counter++}`)
    magerie.fs.mkdir(dir, true)
    const path = magerie.fs.join(dir, name)
    const w = magerie.fs.writeFileBuffer(path, tile().bytes)
    if (!w.ok) throw new Error(`fixture write failed: ${w.error.message}`)
    return path
}

type AddNodes = Extract<NodeGraphAction, { type: "addNodes" }>
const addNodesOf = (log: NodeGraphAction[]): AddNodes[] => log.filter((a): a is AddNodes => a.type === "addNodes")

describeIf(HAS_DROP, "a place's .glb dropped on the board", () => {
    afterEach(() => {
        releaseAllScenes()
        releaseAllMeshes()
    })

    test("opens as a Scene node named for the file, drawn in its body, one undo step", async () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a) => log.push(a)} />)
        expect(fileDrop("node-graph", [tilePath("forest tile.glb")])).toBe(true)
        await settle("an addNodes action", () => addNodesOf(log).length > 0)
        const actions = addNodesOf(log)
        expect(actions.length).toBe(1)
        const node = actions[0].nodes[0]
        expect(node.type).toBe("scene")
        expect(node.label).toBe("forest tile")
        // The import runs on a worker: the node is there first, the scene after.
        await settle("the import landed", () => (magerie.scene!.info(peekSceneForNode(node.id)!)?.objects ?? 0) > 0)
        const info = magerie.scene!.info(peekSceneForNode(node.id)!)!
        expect(info.objects).toBe(89)
        expect(info.shownTriangles).toBe(tile().placedTriangles)
        // No Mesh made on the way.
        expect(peekMeshForNode(node.id)).toBeUndefined()
        await settle("the preview", () => {
            try { return getRect(`scene-preview-${node.id}`).width > 0 } catch { return false }
        })
        expectElement(`scene-preview-${node.id}`).toBeVisible()
        expectElement(`scene-preview-${node.id}`).toBeInsideOf(`node-${node.id}`)
    })

    test("the pill says what it became and opens the file as one Mesh instead", async () => {
        const log: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a) => log.push(a)} />)
        expect(fileDrop("node-graph", [tilePath("grove.glb")])).toBe(true)
        await settle("an addNodes action", () => addNodesOf(log).length > 0)
        const scene = addNodesOf(log)[0].nodes[0]
        const button = `scene-open-as-mesh-${scene.id}`
        await settle("the note", () => {
            try { return getRect(button).width > 0 } catch { return false }
        })
        expectElement(button).toBeVisible()
        expectElement(button).toMeetWCAG("AA")
        click(button)
        await settle("the swap", () => addNodesOf(log).length > 1)
        const removed = log.find((a): a is Extract<NodeGraphAction, { type: "removeNodes" }> => a.type === "removeNodes")
        expect(removed?.nodeIds).toEqual([scene.id])
        const swap = addNodesOf(log)[1]
        expect(swap.label).toBe("Open as one Mesh")
        const mesh = swap.nodes.find(n => n.type === "mesh")!
        expect(mesh.label).toBe("grove")
        const meshInfo = magerie.mesh!.info(peekMeshForNode(mesh.id)!)!
        // One object with a part a node of the file's.
        expect(meshInfo.parts!.length).toBe(87)
        // The note went with its node.
        await settle("the note gone", () => {
            try { return getRect(button).width === 0 } catch { return true }
        })
    })
})

const NODE = "scene-save-n1"
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
const docPath = `${magerie.fs?.tempDir}/scene-save-${stamp}.mage`
const handles: DocumentHandle[] = []

function savedWithTile(): DocumentHandle {
    const made = createDocument(docPath, "Scene Save")
    if (!made.ok) throw new Error("create failed")
    handles.push(made.value)
    made.value.updateGraph({ nodes: [createGraphNode({ type: "scene", id: NODE, x: 0, y: 0, label: "Tile" })], connections: [], annotations: [] } as never)
    expect(importGlbToNode(NODE, tile().bytes).ok).toBe(true)
    expect(made.value.save(() => sceneNodeBaker(made.value)(NODE)).ok).toBe(true)
    return made.value
}

function reopen(): DocumentHandle {
    const opened = openDocumentForEdit(docPath, getNodeRegistry())
    if (!opened.ok) throw new Error("reopen failed")
    handles.push(opened.value)
    restoreScenes(opened.value.document, opened.value)
    return opened.value
}

function countWrites(handle: DocumentHandle): () => string[] {
    const ids: string[] = []
    const write = handle.writeAsset.bind(handle)
    handle.writeAsset = (...args: Parameters<DocumentHandle["writeAsset"]>) => {
        ids.push(args[0])
        return write(...args)
    }
    return () => ids
}

describe("scenes in the document (10.1)", () => {
    afterEach(() => {
        releaseAllScenes()
        for (const h of handles.splice(0)) h.close()
        magerie.fs?.delete(docPath)
    })

    test("a scene saves as its node's assets and comes back on open with the same hash", () => {
        const first = savedWithTile()
        const hash = magerie.scene!.info(peekSceneForNode(NODE)!)!.hash
        expect(first.hasAsset(sceneAssetId(NODE))).toBe(true)
        const sources = magerie.scene!.sources(peekSceneForNode(NODE)!)!
        for (const s of sources) expect(first.hasAsset(sceneSourceAssetId(NODE, s.id))).toBe(true)
        expect(first.document.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(CURRENT_SCHEMA_VERSION).toBe("2.11.0")
        first.close()
        handles.splice(0)
        releaseAllScenes()

        reopen()
        // Parked, not loaded: the open reads nothing the board does not show.
        expect(peekSceneForNode(NODE)).toBeUndefined()
        const id = liveSceneForNode(NODE)!
        expect(magerie.scene!.info(id)!.hash).toBe(hash)
        expect(magerie.scene!.sources(id)!.every(s => s.loaded)).toBe(true)
    })

    test("an eye rewrites the tables only; an unchanged scene writes nothing", () => {
        const handle = savedWithTile()
        const writes = countWrites(handle)
        expect(handle.save(() => sceneNodeBaker(handle)(NODE)).ok).toBe(true)
        expect(writes().length).toBe(0)
        const trees = magerie.scene!.objects(peekSceneForNode(NODE)!)!.find(r => r.name === "Trees")!
        expect(setSceneObjectShown(NODE, trees.id, false)).toBe(true)
        expect(handle.save(() => sceneNodeBaker(handle)(NODE)).ok).toBe(true)
        expect(writes()).toEqual([sceneAssetId(NODE)])
    })

    test("a scene whose saved tables do not load is kept as saved", () => {
        const first = savedWithTile()
        first.writeAsset(sceneAssetId(NODE), "scene", new Uint8Array([1, 2, 3]).buffer)
        expect(first.save(() => {}).ok).toBe(true)
        first.close()
        handles.splice(0)
        releaseAllScenes()
        const opened = reopen()
        liveSceneForNode(NODE)
        expect(hasUnloadableScene(NODE)).toBe(true)
        const writes = countWrites(opened)
        expect(opened.save(() => sceneNodeBaker(opened)(NODE)).ok).toBe(true)
        expect(writes().length).toBe(0)
    })

    test("a duplicated Scene node holds the same scene", () => {
        expect(importGlbToNode("scene-dup-a", tile().bytes).ok).toBe(true)
        expect(copySceneToNode("scene-dup-b", "scene-dup-a")).toBe(true)
        expect(magerie.scene!.info(sceneForNode("scene-dup-b")!)!.hash).toBe(magerie.scene!.info(sceneForNode("scene-dup-a")!)!.hash)
        // A node with no scene copies nothing.
        expect(copySceneToNode("scene-dup-c", "no-such-node")).toBe(false)
    })

    test("asset ids name their node and part", () => {
        expect(parseSceneAssetId("scene-n_1.mscene")).toEqual({ nodeId: "n_1", kind: "scene" })
        expect(parseSceneAssetId("scene-n_1.s12.mmesh")).toEqual({ nodeId: "n_1", kind: "source", sourceId: 12 })
        expect(parseSceneAssetId("scene-n_1.p3.png")).toEqual({ nodeId: "n_1", kind: "picture", index: 3 })
        expect(parseSceneAssetId("mesh-n_1.mmesh")).toBe(null)
    })
})
