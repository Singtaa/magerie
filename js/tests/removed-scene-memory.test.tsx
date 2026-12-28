// A removed Scene node gives its GPU view back (#1488).
//
// An imported .glb is a Scene node. Its scene stays while the document is
// open, for the undo, and its GPU view stayed with it: every surface and
// every picture, 24.5 MB for a small model with one 2048 px picture, for
// each model brought in and removed. Now the view goes with the node
// (settleScenes) and an undo makes it again from what the scene still holds:
// its objects, its meshes and its pictures' compressed bytes.
//
// The board here has the app's own history (useGraphActions) and its way
// between levels (useSubgraphNavigation, useBoardGraphSwap, useHistoryWalk),
// so Delete, Undo, Redo and going into a Subgraph are the real ones. Inside
// one, the Scenes outside are on another level, not removed. The memory is judged on the Mac: D3D's driver
// keeps what is destroyed counted for a while (mesh-pass-targets-memory).

import React, { useCallback, useReducer, useRef, useState } from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, fileDrop, settle, click, pressKey, primaryModifier, getRect, flushAll, advanceFrames } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions, createGraphNode, runtimeGraphToSubgraph } from "../src/node-graph"
import type { Graph, GraphCommandBridge } from "../src/node-graph"
import { useSubgraphNavigation, useBoardGraphSwap, useUndoRedoGraphReset, useHistoryWalk, boardKeysReducer, INITIAL_BOARD_KEYS } from "../src/app"
import type { SubgraphFrame, UseSubgraphNavigationResult } from "../src/app"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import { isWindowsPlatform } from "../src/utils"
import { peekSceneForNode, releaseAllScenes, sceneImportState } from "../src/scene"
import { releaseAllMeshes } from "../src/mesh"
import { madeTileGlb } from "./test-helpers/madeTileGlb"

const HAS_DROP = typeof magerie.injectFileDrop === "function" && magerie.scene !== undefined
const JUDGE_MEMORY = !isWindowsPlatform() && (magerie._liveAllocationsForTests?.().gpuBytes ?? -1) >= 0

// 13 pictures of 512 px: 13 MB of them on the GPU, 17 MB with their mips.
const PICTURES_MB = 13
let tileCache: ArrayBuffer | null = null
const tile = () => (tileCache ??= madeTileGlb({ pictureSize: 512 }).bytes)

let counter = 0
function tilePath(): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `removed scene ${Date.now()}-${counter++}`)
    magerie.fs.mkdir(dir, true)
    const path = magerie.fs.join(dir, "tile.glb")
    const w = magerie.fs.writeFileBuffer(path, tile())
    if (!w.ok) throw new Error(`fixture write failed: ${w.error.message}`)
    return path
}

const SUB = "sub"
const INNER = "inner-noise"

let graphNow: Graph = { nodes: [], connections: [] }
let nav: UseSubgraphNavigationResult | null = null

/** A Subgraph with one Noise node in it, low on the board. */
function rootWithSubgraph(): Graph {
    const sub = createGraphNode({ type: "subgraph", id: SUB, x: 40, y: 420 })
    sub.subgraph = runtimeGraphToSubgraph({ nodes: [createGraphNode({ type: "noise", id: INNER, x: 40, y: 420 })], connections: [] }, createEmptyActionBar())
    return { nodes: [sub], connections: [] }
}

function Board({ root }: { root?: Graph }) {
    const [initial] = useState<Graph>(() => root ?? { nodes: [], connections: [] })
    const [{ documentKey, documentSwitchKey }, dispatchBoardKeys] = useReducer(boardKeysReducer, INITIAL_BOARD_KEYS)
    const navigateBoard = useCallback(() => dispatchBoardKeys({ type: "navigate" }), [])
    const graphRef = useRef<Graph>(initial)
    const subgraphPathRef = useRef<SubgraphFrame[]>([])
    const currentActionBarRef = useRef<ActionBarData>(createEmptyActionBar())
    const [, setActionBarSeed] = useState<ActionBarData | undefined>(undefined)
    const onActionApplied = useCallback((_: unknown, next: Graph) => { graphRef.current = next }, [])
    const getLevel = useCallback(() => subgraphPathRef.current.map(f => f.nodeId), [])
    const { graph, handleAction, undo, redo, getGraph, setGraph, clearHistory, actionLog } = useGraphActions(initial, { onActionApplied, getLevel })
    const graphForChild = useBoardGraphSwap({ documentKey, documentSwitchKey, incomingGraph: graphRef.current, managedGraph: graph, setGraph, clearHistory })
    const levels = useSubgraphNavigation({
        graphRef, subgraphPathRef, graphBridgeRef: useRef<GraphCommandBridge | null>(null), currentActionBarRef, setActionBarSeed,
        isPlayingRef: useRef(false), pauseRef: useRef(() => {}), navigateBoard, setPipelineGraph: () => {}, setIsDirty: () => {},
    })
    const { runUndoRedo } = useUndoRedoGraphReset({
        getGraph, isAtSavePoint: () => actionLog.isAtSavePoint(), onGraphReset: g => { graphRef.current = g }, onDirtySync: () => {},
    })
    const { walk } = useHistoryWalk({ log: actionLog, getLevel, goToLevel: levels.goToLevel, runUndoRedo, undo, redo })
    graphNow = graph
    nav = levels
    return (
        <NodeGraphTestWrapper
            key={documentKey}
            initialGraph={graphForChild}
            actionLog={actionLog}
            onAction={handleAction}
            graphUndo={() => walk("undo")}
            graphRedo={() => walk("redo")}
        />
    )
}

/** The GPU's memory with the 3D pass's kept targets gone: a target no pass
 *  drew into for 60 frames is freed (#1279). */
function gpuMB(): number {
    for (let i = 0; i < 70; i++) magerie.forceRender()
    magerie.runGC()
    return JUDGE_MEMORY ? magerie._liveAllocationsForTests!().gpuBytes / 1048576 : 0
}

function shows(testId: string): boolean {
    try { return getRect(testId).width > 0 } catch { return false }
}

/** The tile dropped on the level on screen: its Scene node. */
async function dropTile(): Promise<string> {
    expect(fileDrop("node-graph", [tilePath()])).toBe(true)
    await settle("the node", () => graphNow.nodes.some(n => n.type === "scene"))
    const id = graphNow.nodes.find(n => n.type === "scene")!.id
    await settle("the node drawn", () => shows(`node-${id}`))
    return id
}

async function remove(id: string): Promise<void> {
    click(`node-${id}`)
    pressKey("Delete", "Delete", 0, { expectTaken: true })
    await settle("the node gone", () => !shows(`node-${id}`))
}

function goTo(inside: boolean): void {
    if (inside) nav!.enterSubgraph(SUB)
    else nav!.exitSubgraph(0)
    flushAll()
    advanceFrames(2)
    expect(nav!.subgraphPath.map(f => f.nodeId)).toEqual(inside ? [SUB] : [])
}

const undo = (redo = false) => pressKey("z", "KeyZ", primaryModifier() | (redo ? magerie.Modifier.Shift : 0), { expectTaken: true })

describeIf(HAS_DROP, "a removed Scene node gives its GPU view back (#1488)", () => {
    beforeEach(() => { releaseAllScenes() })
    afterEach(() => {
        mountTestHarness(null)
        releaseAllScenes()
        releaseAllMeshes()
    })

    test("on Delete and on a redo of it; an undo draws the scene again", async () => {
        mountTestHarness(<Board />)
        const id = await dropTile()
        const preview = `scene-preview-${id}`
        await settle("the preview", () => shows(preview), { pump: "frames" })
        const scene = peekSceneForNode(id)!
        const objects = magerie.scene!.info(scene)!.objects
        expect(objects).toBeGreaterThan(0)
        const drawn = gpuMB()

        await remove(id)
        const without = gpuMB()
        if (JUDGE_MEMORY) expect(drawn - without).toBeGreaterThan(PICTURES_MB)
        // What the undo needs is kept.
        expect(peekSceneForNode(id)).toBe(scene)
        expect(magerie.scene!.info(scene)!.objects).toBe(objects)

        undo()
        await settle("the preview again", () => shows(preview), { pump: "frames" })
        expect(sceneImportState(id)).toBeUndefined()
        // Liveness: the view is really there again.
        if (JUDGE_MEMORY) expect(gpuMB() - without).toBeGreaterThan(PICTURES_MB)

        undo(true)
        await settle("gone by the redo", () => !shows(`node-${id}`))
        expect(gpuMB() - without).toBeLessThan(PICTURES_MB / 2)
    })

    test("an import still out when its node is removed lands all the same, and an undo shows it", async () => {
        mountTestHarness(<Board />)
        const id = await dropTile()
        expect(sceneImportState(id)?.kind).toBe("running")
        await remove(id)
        const scene = peekSceneForNode(id)!
        await settle("the import landed", () => (magerie.scene!.info(scene)?.objects ?? 0) > 0, { pump: "frames" })
        undo()
        await settle("the preview", () => shows(`scene-preview-${id}`), { pump: "frames" })
    })

    test("a Scene outside a Subgraph keeps its view while you are inside, edit there and come out", async () => {
        mountTestHarness(<Board root={rootWithSubgraph()} />)
        const id = await dropTile()
        const preview = `scene-preview-${id}`
        await settle("the preview", () => shows(preview), { pump: "frames" })
        const drawn = gpuMB()

        goTo(true)
        expect(shows(`node-${id}`)).toBe(false)
        expect(sceneImportState(id)).toBeUndefined()
        if (JUDGE_MEMORY) expect(drawn - gpuMB()).toBeLessThan(PICTURES_MB / 2)
        await remove(INNER)
        if (JUDGE_MEMORY) expect(drawn - gpuMB()).toBeLessThan(PICTURES_MB / 2)
        undo()
        await settle("the inner node back", () => shows(`node-${INNER}`))
        if (JUDGE_MEMORY) expect(drawn - gpuMB()).toBeLessThan(PICTURES_MB / 2)

        goTo(false)
        // Nothing is made again: no "Opening..." line, the picture at once.
        expect(sceneImportState(id)).toBeUndefined()
        expect(shows(preview)).toBe(true)
    })

    test("a Scene inside a Subgraph gives its view back, removed itself or with the Subgraph; an undo from outside brings it back", async () => {
        mountTestHarness(<Board root={rootWithSubgraph()} />)
        goTo(true)
        const id = await dropTile()
        const preview = `scene-preview-${id}`
        await settle("the preview", () => shows(preview), { pump: "frames" })
        const drawn = gpuMB()

        await remove(id)
        const without = gpuMB()
        if (JUDGE_MEMORY) expect(drawn - without).toBeGreaterThan(PICTURES_MB)
        goTo(false)
        undo()
        await settle("back inside, the preview", () => shows(preview), { pump: "frames" })
        expect(nav!.subgraphPath.length).toBe(1)
        if (JUDGE_MEMORY) expect(gpuMB() - without).toBeGreaterThan(PICTURES_MB)

        goTo(false)
        await remove(SUB)
        if (JUDGE_MEMORY) expect(gpuMB() - without).toBeLessThan(PICTURES_MB / 2)
        undo()
        await settle("the Subgraph back", () => shows(`node-${SUB}`))
        // Made on a worker, on the GPU once it is drawn: go in and look.
        goTo(true)
        await settle("its Scene drawn", () => shows(preview), { pump: "frames" })
        if (JUDGE_MEMORY) expect(gpuMB() - without).toBeGreaterThan(PICTURES_MB)
    })
})
