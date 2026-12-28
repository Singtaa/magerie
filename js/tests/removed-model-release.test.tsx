// A removed node's mesh, scene or effect is freed once nothing can bring the
// node back (#1490, app/useRemovedModels.ts), and never before.
//
// One kept for nothing is about 6 MB for a small model, 100 MB for a scan of
// 100 MB. What can still need it: an undo or a redo (100 steps), a paste of a
// copy (the paste takes the model from the source node's id), and an editor
// open on it. Each is tried here at its edge, then taken away.
//
// The history is 100 steps deep in the app. One case walks all of it, there and
// back; the others lower the depth, since what they check happens at its edge.
//
// The board has the app's own history, way between levels and pipeline sync
// (useGraphActions, useSubgraphNavigation, useGraphPipelineSync: the paste's
// copy is made there). One test drives the App itself, for its wiring.

import React, { useCallback, useReducer, useRef, useState } from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, settle, click, pressKey, primaryModifier, getText, elementExists, type, flushAll, advanceFrames } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import { pipelineSyncTestOptions } from "./test-helpers"
import { mountProductionApp, addNoiseNode } from "./test-helpers/productionApp"
import { madeTileGlb } from "./test-helpers/madeTileGlb"
import { useGraphActions, createGraphNode, runtimeGraphToSubgraph, meshStep, effectOpStep, getClipboardPackage } from "../src/node-graph"
import { clearClipboardPackage } from "../src/node-graph/hooks"
import type { Graph, GraphCommandBridge, NodeGraphAction } from "../src/node-graph"
import { meshNodeBaker, restoreMeshes, useSubgraphNavigation, useBoardGraphSwap, useUndoRedoGraphReset, useHistoryWalk, useGraphPipelineSync, useRemovedModels, boardKeysReducer, INITIAL_BOARD_KEYS } from "../src/app"
import type { SubgraphFrame, UseSubgraphNavigationResult } from "../src/app"
import { _checkRemovedModelsForTests } from "../src/app/testing"
import { toExecutableNodes, usePipeline } from "../src/pipeline"
import type { NativePipelineEngine } from "../src/pipeline"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import type { ActionLog } from "../src/actions"
import type { DocumentHandle } from "../src/document"
import { createDocument, meshAssetId, openDocumentForEdit } from "../src/document"
import { boardPortId } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { heldMeshes, meshForNode, peekMeshForNode, releaseAllMeshes, skeletonForNode } from "../src/mesh"
import { importGlbToNode, peekSceneForNode, releaseAllScenes } from "../src/scene"
import { effectForNode, liveEffectForNode, releaseAllEffects } from "../src/effect"

const HAS_MODELS = magerie.mesh !== undefined && magerie.scene !== undefined && magerie.effect !== undefined

/** The app's depth, which useGraphActions has by itself. */
const UNDO_STEPS = 100
/** The lowered depth. */
const FEW_STEPS = 6
const MODEL = "model"
const MARK = "mark"
const SUB = "sub"

interface Kind {
    type: "mesh" | "scene" | "effect"
    /** Gives the node a model unlike a new node's. */
    seed: (nodeId: string) => void
    peek: (nodeId: string) => string | undefined
    /** What the model holds, to tell a kept one from one made again. */
    content: (modelId: string) => string
    exists: (modelId: string) => boolean
}

let tileCache: ArrayBuffer | null = null
const KINDS: Kind[] = [{
    type: "mesh",
    seed: id => {
        const mesh = meshForNode(id)!
        const vert = magerie.mesh!.elements(mesh)!.verts[0].id
        expect(magerie.mesh!.apply(mesh, { op: "transform", verts: [vert], translate: [0, 0.5, 0] })).not.toBeNull()
    },
    peek: peekMeshForNode,
    content: id => magerie.mesh!.info(id)!.hash,
    exists: id => magerie.mesh!.info(id) !== null,
}, {
    type: "scene",
    seed: id => { expect(importGlbToNode(id, (tileCache ??= madeTileGlb({ pictureSize: 16 }).bytes)).ok).toBe(true) },
    peek: peekSceneForNode,
    content: id => { const i = magerie.scene!.info(id)!; return `${i.objects} objects, ${i.pictures} pictures` },
    exists: id => magerie.scene!.info(id) !== null,
}, {
    type: "effect",
    // A preset: an empty one has its preset buttons where a click selects the node.
    seed: id => {
        effectForNode(id)
        expect(effectOpStep(null, id, { op: "preset", name: "Hit burst" })).not.toBeNull()
        flushAll()
    },
    peek: liveEffectForNode,
    content: id => magerie.effect!.toJson(id)!,
    exists: id => magerie.effect!.info(id) !== null,
}]
const MESH = KINDS[0]

interface Api { act: (action: NodeGraphAction) => void; graph: Graph; log: ActionLog; nav: UseSubgraphNavigationResult; engine: NativePipelineEngine }
let api: Api
let openNodes: string[] = []

function rootGraph(): Graph {
    const sub = createGraphNode({ type: "subgraph", id: SUB, x: 440, y: 440 })
    sub.subgraph = runtimeGraphToSubgraph({ nodes: [createGraphNode({ type: "noise", id: "inner", x: 40, y: 440 })], connections: [] }, createEmptyActionBar())
    return { nodes: [createGraphNode({ type: "noise", id: MARK, x: 40, y: 440 }), sub], connections: [] }
}

function Board({ depth = FEW_STEPS }: { depth?: number }) {
    const [initial] = useState(rootGraph)
    const [{ documentKey, documentSwitchKey }, dispatchBoardKeys] = useReducer(boardKeysReducer, INITIAL_BOARD_KEYS)
    const navigateBoard = useCallback(() => dispatchBoardKeys({ type: "navigate" }), [])
    const graphRef = useRef<Graph>(initial)
    const subgraphPathRef = useRef<SubgraphFrame[]>([])
    const currentActionBarRef = useRef<ActionBarData>(createEmptyActionBar())
    const [, setActionBarSeed] = useState<ActionBarData | undefined>(undefined)
    const onActionApplied = useCallback((_: unknown, next: Graph) => { graphRef.current = next }, [])
    const getLevel = useCallback(() => subgraphPathRef.current.map(f => f.nodeId), [])
    const { graph, handleAction, undo, redo, getGraph, setGraph, clearHistory, actionLog } = useGraphActions(initial, { onActionApplied, getLevel, maxHistorySize: depth === UNDO_STEPS ? undefined : depth })
    const graphForChild = useBoardGraphSwap({ documentKey, documentSwitchKey, incomingGraph: graphRef.current, managedGraph: graph, setGraph, clearHistory })
    const nav = useSubgraphNavigation({
        graphRef, subgraphPathRef, graphBridgeRef: useRef<GraphCommandBridge | null>(null), currentActionBarRef, setActionBarSeed,
        isPlayingRef: useRef(false), pauseRef: useRef(() => {}), navigateBoard, setPipelineGraph: () => {}, setIsDirty: () => {},
    })
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const setPipelineGraphRef = useRef<(graph: Graph) => void>(() => {})
    const { runUndoRedo } = useUndoRedoGraphReset({
        getGraph, isAtSavePoint: () => actionLog.isAtSavePoint(), onGraphReset: g => { graphRef.current = g; setPipelineGraphRef.current(g) }, onDirtySync: () => {},
    })
    const { walk } = useHistoryWalk({ log: actionLog, getLevel, goToLevel: nav.goToLevel, runUndoRedo, undo, redo })
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef: useRef<DocumentHandle | null>(null) }))
    const act = (action: NodeGraphAction) => { handleAction(action); sync.handleAction(action) }
    dispatchGraphActionRef.current = act
    setPipelineGraphRef.current = g => sync.setPipelineGraph(toExecutableNodes(g.nodes), g.connections)
    const navRef = useRef(nav)
    navRef.current = nav
    const [models] = useState(() => ({
        getDocumentGraph: () => navRef.current.reconstructRootGraph(), getOpenNodes: () => openNodes,
        dropNodeOutputs: (nodeId: string) => pipe.engine.dropNodeOutputs(nodeId),
    }))
    useRemovedModels(actionLog, models)
    api = { act, graph, log: actionLog, nav, engine: pipe.engine }
    return (
        <NodeGraphTestWrapper key={documentKey} initialGraph={graphForChild} actionLog={actionLog} onAction={act}
            graphUndo={() => walk("undo")} graphRedo={() => walk("redo")} />
    )
}

const check = () => _checkRemovedModelsForTests()
const has = (id: string) => api.graph.nodes.some(n => n.id === id)
const press = (key: "c" | "v" | "z", shift = false) =>
    pressKey(key, `Key${key.toUpperCase()}`, primaryModifier() | (shift ? magerie.Modifier.Shift : 0), { expectTaken: true })
const undo = () => press("z")
const redo = () => press("z", true)

function act(action: NodeGraphAction): void {
    api.act(action)
    flushAll()
}

let label = 0
/** `n` undo steps that touch no model. */
function steps(n: number): void {
    for (let i = 0; i < n; i++) act({ type: "renameNode", nodeId: MARK, label: `Mark ${++label}` })
}

/** A node of the kind on the level on screen, its model seeded; the model's id. */
function bringIn(kind: Kind, id = MODEL): string {
    act({ type: "addNode", node: createGraphNode({ type: kind.type, id, x: 40, y: 40 }) })
    kind.seed(id)
    const model = kind.peek(id)!
    check()
    expect(kind.exists(model)).toBe(true)
    return model
}

function remove(id = MODEL): void {
    act({ type: "removeNodes", nodeIds: [id] })
    expect(has(id)).toBe(false)
}

function copy(id: string): void {
    expect(selectNode(id)).toBe(true)
    press("c")
    flushAll()
    expect(getClipboardPackage()?.nodes.map(n => n.id)).toEqual([id])
}

/** Pastes the node clipboard; the pasted node's id. */
function paste(): string {
    const before = new Set(api.graph.nodes.map(n => n.id))
    press("v")
    flushAll()
    const made = api.graph.nodes.filter(n => !before.has(n.id))
    expect(made).toHaveLength(1)
    return made[0].id
}

function releaseModels(): void {
    releaseAllMeshes()
    releaseAllScenes()
    releaseAllEffects()
}

describeIf(HAS_MODELS, "a removed model is freed once nothing can bring it back (#1490)", () => {
    beforeEach(() => {
        openNodes = []
        // A copy the test before left keeps its node's model.
        clearClipboardPackage()
        releaseModels()
    })
    afterEach(() => {
        mountTestHarness(null)
        releaseModels()
    })

    for (const kind of KINDS) {
        // The mesh's walk is the full one.
        const depth = kind === MESH ? UNDO_STEPS : FEW_STEPS
        test(`${kind.type}: kept through the last undo step that can bring it back, freed on the next`, async () => {
            mountTestHarness(<Board depth={depth} />)
            const model = bringIn(kind)
            const content = kind.content(model)
            remove()
            steps(depth - 1)
            check()
            // The delete is the oldest of the steps: every undo there is.
            for (let i = 0; i < depth; i++) undo()
            expect(has(MODEL)).toBe(true)
            expect(api.log.canUndo).toBe(false)
            expect(kind.peek(MODEL)).toBe(model)
            expect(kind.content(model)).toBe(content)

            for (let i = 0; i < depth; i++) redo()
            expect(has(MODEL)).toBe(false)
            check()
            expect(kind.exists(model)).toBe(true)

            steps(1)
            // On its own, with no call from here.
            await settle("the model freed", () => !kind.exists(model))
            expect(kind.peek(MODEL)).toBeUndefined()
        })

        test(`${kind.type}: copied then deleted, a paste has the source's content after undo has dropped it`, async () => {
            mountTestHarness(<Board />)
            const model = bringIn(kind)
            const content = kind.content(model)
            copy(MODEL)
            remove()
            steps(FEW_STEPS)
            check()
            expect(kind.exists(model)).toBe(true)

            const pasted = paste()
            const copied = kind.peek(pasted)!
            expect(copied).not.toBe(model)
            expect(kind.content(copied)).toBe(content)
            check()
            // Still on the clipboard: another paste would read it.
            expect(kind.exists(model)).toBe(true)

            // Another copy takes its place. The pasted node shared the source's data.
            copy(MARK)
            await settle("the source freed", () => !kind.exists(model))
            expect(kind.peek(pasted)).toBe(copied)
            expect(kind.content(copied)).toBe(content)
        })
    }

    test("the mesh a removed node last put out goes with it, and not while an undo can bring the node back", async () => {
        mountTestHarness(<Board />)
        const held = magerie.mesh!.snapshotCount()
        const port = boardPortId(MODEL, "out-mesh")
        const shown = async () => {
            await api.engine.execute()
            await settle("the node's output", () => api.engine.getNodeOutput(MODEL, port)?.type === "mesh")
            return (api.engine.getNodeOutput(MODEL, port) as { handle: string }).handle
        }
        const model = bringIn(MESH)
        const content = MESH.content(model)
        const output = await shown()
        expect(magerie.mesh!.snapshotHash(output)).toBe(content)

        remove()
        steps(FEW_STEPS - 1)
        check()
        expect(magerie.mesh!.snapshotHash(output)).toBe(content)
        for (let i = 0; i < FEW_STEPS; i++) undo()
        expect(has(MODEL)).toBe(true)
        // The output kept for it, not one made again.
        expect(await shown()).toBe(output)

        for (let i = 0; i < FEW_STEPS; i++) redo()
        expect(has(MODEL)).toBe(false)
        check()
        expect(magerie.mesh!.snapshotHash(output)).toBe(content)
        steps(1)
        check()
        expect(MESH.exists(model)).toBe(false)
        expect(magerie.mesh!.snapshotHash(output)).toBeNull()
        expect(magerie.mesh!.snapshotCount()).toBe(held)
    })

    test("cut then paste on the same board, twice, and undo of the cut still has its own mesh", () => {
        mountTestHarness(<Board />)
        const model = bringIn(MESH)
        const content = MESH.content(model)
        copy(MODEL)
        remove()
        check()
        const first = paste()
        check()
        const second = paste()
        check()
        expect([first, second].map(id => MESH.content(MESH.peek(id)!))).toEqual([content, content])
        while (!has(MODEL)) undo()
        expect(MESH.peek(MODEL)).toBe(model)
        expect(MESH.content(model)).toBe(content)
    })

    test("a duplicate that shares the source keeps its mesh when the source is freed, and takes edits", () => {
        mountTestHarness(<Board />)
        const model = bringIn(MESH)
        const content = MESH.content(model)
        act({ type: "addNode", node: createGraphNode({ type: "mesh", id: "twin", x: 440, y: 40 }) })
        act({ type: "clonePaintedTextures", idMap: new Map([[MODEL, "twin"]]), layerIdMaps: new Map() })
        const twin = MESH.peek("twin")!
        expect(MESH.content(twin)).toBe(content)
        remove()
        steps(FEW_STEPS)
        check()
        expect(MESH.exists(model)).toBe(false)
        expect(MESH.content(twin)).toBe(content)
        MESH.seed("twin")
        expect(MESH.content(twin)).not.toBe(content)
    })

    test("a redo holds it: freed when a new step ends the redo", () => {
        mountTestHarness(<Board />)
        const model = bringIn(MESH)
        undo()
        expect(has(MODEL)).toBe(false)
        check()
        expect(MESH.exists(model)).toBe(true)
        redo()
        expect(has(MODEL)).toBe(true)
        expect(MESH.peek(MODEL)).toBe(model)
        undo()
        steps(1)
        check()
        expect(MESH.exists(model)).toBe(false)
    })

    test("the mesh's own edit steps leave the history with it", () => {
        mountTestHarness(<Board />)
        const model = bringIn(MESH)
        const vert = magerie.mesh!.elements(model)!.verts[1].id
        expect(meshStep(api.log, MODEL, [{ op: "transform", verts: [vert], translate: [0.25, 0, 0] }]).applied).toHaveLength(1)
        remove()
        steps(FEW_STEPS - 1)
        check()
        expect(api.log.getActionsByScope(`node:${MODEL}`)).toHaveLength(1)
        steps(1)
        check()
        expect(MESH.exists(model)).toBe(false)
        // Every step left is one an Undo press shows.
        expect(api.log.getActions()).toHaveLength(FEW_STEPS)
        expect(api.log.getActionsByScope(`node:${MODEL}`)).toHaveLength(0)
    })

    test("on every level: one on the board above is kept while you work inside, one inside goes with its Subgraph", () => {
        mountTestHarness(<Board />)
        const above = bringIn(MESH)
        api.nav.enterSubgraph(SUB)
        flushAll()
        advanceFrames(2)
        expect(api.nav.subgraphPath.map(f => f.nodeId)).toEqual([SUB])
        const inside = bringIn(MESH, "model-inside")
        // Past every step that names the one above.
        for (let i = 0; i < FEW_STEPS + 1; i++) act({ type: "renameNode", nodeId: "inner", label: `Inner ${i}` })
        check()
        expect(MESH.exists(above)).toBe(true)
        expect(MESH.exists(inside)).toBe(true)

        api.nav.exitSubgraph(0)
        flushAll()
        advanceFrames(2)
        check()
        expect(MESH.exists(inside)).toBe(true)
        remove(SUB)
        steps(FEW_STEPS - 1)
        check()
        expect(MESH.exists(inside)).toBe(true)
        steps(1)
        check()
        expect(MESH.exists(inside)).toBe(false)
        expect(MESH.exists(above)).toBe(true)
    })

    test("one open in an editor is kept, and so is one whose node has not reached the board", () => {
        mountTestHarness(<Board />)
        const model = bringIn(MESH)
        // An import makes the mesh first, then adds its node.
        const coming = meshForNode("on-its-way")!
        openNodes = [MODEL]
        remove()
        steps(FEW_STEPS)
        check()
        expect(MESH.exists(model)).toBe(true)
        expect(MESH.exists(coming)).toBe(true)
        openNodes = []
        check()
        expect(MESH.exists(model)).toBe(false)
        expect(MESH.exists(coming)).toBe(true)
    })

    test("a save while undo holds a removed mesh, then one after it is freed: the file has the board's meshes, whole", () => {
        const path = magerie.fs!.join(magerie.fs!.tempDir, `removed-model-${Date.now()}.mage`)
        const created = createDocument(path, "Removed Model")
        if (!created.ok) throw new Error("create failed")
        const doc = created.value
        // The save's own steps (app/useDocumentSave.ts): each Mesh node's mesh, then the GC with the history.
        const save = () => {
            doc.updateGraph(api.nav.reconstructRootGraph() as never)
            const bake = meshNodeBaker(doc)
            expect(doc.save(() => {
                for (const n of api.graph.nodes) if (n.type === "mesh") bake(n.id)
                doc.gcOrphanAssets({ retainedGraphs: api.log.getActions().flatMap(a => a.retainedGraphs ?? []) })
            }).ok).toBe(true)
        }
        try {
            mountTestHarness(<Board />)
            const stays = bringIn(MESH, "stays")
            const model = bringIn(MESH)
            const content = MESH.content(stays)
            save()
            remove()
            check()
            save()
            // An undo still brings it back, so its saved mesh stays too.
            expect(MESH.exists(model)).toBe(true)
            expect(doc.hasAsset(meshAssetId(MODEL))).toBe(true)

            steps(FEW_STEPS)
            check()
            expect(MESH.exists(model)).toBe(false)
            while (api.log.canUndo) undo()
            expect(has(MODEL)).toBe(false)
            save()
            expect(doc.hasAsset(meshAssetId(MODEL))).toBe(false)
            doc.close()

            releaseModels()
            const opened = openDocumentForEdit(path, getNodeRegistry())
            if (!opened.ok) throw new Error("reopen failed")
            restoreMeshes(opened.value.document, opened.value)
            expect(opened.value.document.graph.nodes.filter(n => n.type === "mesh").map(n => n.id)).toEqual(["stays"])
            expect(MESH.content(meshForNode("stays")!)).toBe(content)
            opened.value.close()
        } finally {
            magerie.fs!.delete(path)
        }
    })

    test("a Mesh that wore a Skeleton draws as before once the removed Skeleton is freed", () => {
        mountTestHarness(<Board />)
        act({ type: "addNode", node: createGraphNode({ type: "skeleton", id: "bones", x: 440, y: 40 }) })
        const bones = skeletonForNode("bones")!
        expect(magerie.mesh!.apply(bones, { op: "skeleton", joints: [{ name: "root", at: [0, 0, 0] }, { name: "tip", parent: "root", at: [0, 0.4, 0] }] })).not.toBeNull()
        const turn: [number, number, number, number] = [0, 0, Math.sin(0.25), Math.cos(0.25)]
        expect(magerie.mesh!.apply(bones, { op: "clip", name: "Bend", fps: 30, rotations: { tip: [[0, 0, 0, 1], turn] } })).not.toBeNull()
        const body = bringIn(MESH)
        act({ type: "addConnection", connection: {
            id: "wire", fromNodeId: MODEL, fromPortId: boardPortId(MODEL, "out-mesh"), toNodeId: "bones", toPortId: boardPortId("bones", "in-mesh-1"),
        } })
        expect(magerie.mesh!.wornFrom(body)).toBe("bones")
        expect(magerie.mesh!.apply(body, { op: "bind" })).not.toBeNull()

        const look = () => {
            const info = magerie.mesh!.info(body)!
            const out = magerie.mesh!.render(body, { width: 96, height: 96 })
            const pixels = out && magerie.gpu ? Array.from(magerie.gpu.readbackTexture(out.textureId)!.data) : []
            if (out) magerie.gpu?.releaseTexture(out.textureId)
            return { hash: info.hash, joints: info.skeleton!.map(j => j.name), clips: info.clips!.map(c => c.name), pixels }
        }
        remove("bones")
        steps(FEW_STEPS - 1)
        check()
        expect(MESH.exists(bones)).toBe(true)
        const before = look()
        expect(before.joints).toEqual(["root", "tip"])
        // The cut wire leaves the clips with the skeleton (MeshWear.h Unwear).
        expect(before.clips).toEqual([])
        expect(new Set(before.pixels).size).toBeGreaterThan(4)
        steps(1)
        check()
        expect(MESH.exists(bones)).toBe(false)
        expect(look()).toEqual(before)
        // And it still takes an edit.
        MESH.seed(MODEL)
        expect(MESH.content(body)).not.toBe(before.hash)
    })

    test("in the App: a Mesh node undone away is freed when the next node ends its redo", async () => {
        mountProductionApp()
        await settle("the board", () => elementExists("node-graph"))
        magerie.setFocusByTestId("node-graph")
        pressKey("p", "KeyP", primaryModifier())
        await settle("the omni menu", () => elementExists("omni-search"))
        type("omni-search", "mesh")
        await settle("the Mesh row", () => elementExists("omni-item-mesh") && !elementExists("omni-item-blur"))
        expect(click("omni-item-mesh")).toBe(true)
        await settle("its mesh", () => heldMeshes().size === 1)
        const [[id, model]] = [...heldMeshes()]
        check()
        magerie.setFocusByTestId("node-graph")
        undo()
        await settle("the node gone", () => !elementExists(`node-${id}`))
        check()
        expect(MESH.exists(model)).toBe(true)
        await addNoiseNode()
        expect(getText("debug-selected-nodes")).not.toContain(id)
        await settle("the mesh freed", () => !MESH.exists(model))
    })
})
