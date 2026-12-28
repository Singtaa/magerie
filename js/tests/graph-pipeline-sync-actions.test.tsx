// useGraphPipelineSync action routing — regression pins for the REAL hook.
//
// Field bug (2026-08-03): the `extractFlipbookFrame` composite (frame
// drag-out of a Flipbook strip) was not routed by useGraphPipelineSync's
// action switch, so the pipeline mirror never learned the extracted Image
// node. The user's next wire to that node became a dangling endpoint in the
// pipeline's connection list; native GraphCore rejected EVERY subsequent
// full push atomically, the shadow went stale, and downstream executors
// dispatched without the user's new wires (the "AI generator ignores my
// input image" report). Every other harness in the suite REPLICATES the
// switch; this file mounts the production hook itself, so a missing case
// fails here instead of in the field.

import React, { useEffect, useRef } from "react"
import {
    describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, captureConsole, skip, missing, wallSleep,
} from "./framework"
import { pipelineSyncTestOptions, proxyNode, redVideo } from "./test-helpers"
import { View } from "magerie-react"
import { usePipeline, toExecutableNodes, isGPUAvailable } from "../src/pipeline"
import type { NodeExecutionResult, UsePipelineResult } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import type { UseGraphPipelineSyncResult } from "../src/app"
import { createGraphNode, applyGraphAction, installChildGraphSyncProvider, convertSelectionToSubgraph, effectOpStep } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import { getRootGraphHandle } from "../src/graph-model"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import type { DocumentHandle } from "../src/document"
import { effectForNode, releaseAllEffects } from "../src/effect"
import { peekSceneForNode, releaseAllScenes } from "../src/scene"

interface HarnessApi {
    sync: UseGraphPipelineSyncResult
    pipe: UsePipelineResult
    graphRef: { current: Graph }
}

/** The harnesses' engines, disposed after each test: a read-retry wait an
 *  engine armed (a TransientError re-run) must not outlive its test (#897). */
const harnessPipes = new Set<UsePipelineResult>()
function disposeHarnessPipes(): void {
    for (const pipe of harnessPipes) pipe.dispose()
    harnessPipes.clear()
}

function Harness({ initialGraph, onReady, autoImportSpy, paramSpy, publishSpy }: { initialGraph: Graph; onReady: (api: HarnessApi) => void; autoImportSpy?: (nodeId: string) => void; paramSpy?: (nodeId: string, params: Record<string, unknown>) => void; publishSpy?: (nodeId: string) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    harnessPipes.add(pipe)
    const graphRef = useRef<Graph>(initialGraph)
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({
        graphRef, pipe, dispatchGraphActionRef, docHandleRef,
        updateNodeParams: ((nodeId: string, params: Record<string, unknown>) => {
            paramSpy?.(nodeId, params)
            pipe.updateNodeParams(nodeId as never, params as never)
        }) as UsePipelineResult["updateNodeParams"],
        handlePublishFromNode: (nodeId: string) => { publishSpy?.(nodeId) },
        autoImportFlipbookIfPristine: autoImportSpy,
    }))
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        sync.setPipelineGraph(toExecutableNodes(initialGraph.nodes), initialGraph.connections)
        onReady({ sync, pipe, graphRef })
    })
    return <View testID="sync-harness" style={{ width: 4, height: 4 }} />
}

/** Dispatch through the REAL production pair: authoritative graph first
 *  (applyGraphAction), then the pipeline mirror (handleAction) — the same
 *  order useGraphActions commits in. */
function dispatch(api: HarnessApi, action: NodeGraphAction): void {
    api.graphRef.current = applyGraphAction(api.graphRef.current, action)
    api.sync.handleAction(action)
    flushAll()
}

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id

/** The red clip > Levels > a Video Monitor "mon", Levels grouped into a
 *  Subgraph when asked (Convert to Subgraph, the Monitor outside). */
async function clipThroughLevels(grouped: boolean): Promise<Graph> {
    const proxy = createGraphNode({ type: "videoProxy", id: "proxy", x: 0, y: 0, params: { ...proxyNode(await redVideo()).params } })
    const levels = createGraphNode({ type: "levels", id: "levels", x: 300, y: 0 })
    const monitor = createGraphNode({ type: "videoMonitor", id: "mon", x: 600, y: 0 })
    const graph: Graph = {
        nodes: [proxy, levels, monitor],
        connections: [
            { id: "c-in", fromNodeId: "proxy", fromPortId: portOf(proxy, "out-video", true), toNodeId: "levels", toPortId: portOf(levels, "in-image", false) },
            { id: "c-mon", fromNodeId: "levels", fromPortId: portOf(levels, "out-image", true), toNodeId: "mon", toPortId: portOf(monitor, "in-video", false) },
        ],
    }
    if (!grouped) return graph
    const res = convertSelectionToSubgraph(graph, new Set(["levels"]))
    if (!res) throw new Error("nothing converted")
    return res.graph
}

/** The video the Monitor plays, as its body reads it, once `done` holds or
 *  about a second has passed (the store flushes on a timer). */
async function monitorVideo(api: HarnessApi, done: (json: string | undefined) => boolean): Promise<string | undefined> {
    const read = () => api.pipe.playbackStore.getSnapshot().nodeVideoOutputs.get("mon")
    for (let i = 0; i < 50 && !done(read()); i++) {
        await wallSleep(20)
        flushAll()
    }
    return read()
}

describe("useGraphPipelineSync action routing (real hook)", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
    })
    afterEach(disposeHarnessPipes)

    test("extractFlipbookFrame reaches the pipeline; the follow-up wire push is accepted", () => {
        const flipbook = createGraphNode({ type: "flipbook", x: 0, y: 0 })
        const gen = createGraphNode({ type: "blur", x: 600, y: 0 })
        let api: HarnessApi | undefined
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [flipbook, gen], connections: [] }}
                onReady={(a) => { api = a }}
            />,
        )
        flushAll()
        expect(!!api).toBe(true)
        if (!api) return

        const cap = captureConsole()
        try {
            // 1. Alt-drag a frame out: the composite carries ONLY the new
            //    node (alt = copy; `frames` stays undefined).
            const img = createGraphNode({ type: "image", x: 300, y: 0 })
            img.params = { ...img.params, assetRef: "asset:frame-1" }
            dispatch(api, {
                type: "extractFlipbookFrame",
                node: img,
                flipbookNodeId: flipbook.id,
                frames: undefined,
                activeFrame: undefined,
            } as NodeGraphAction)

            // 2. Wire the extracted node into the generator (the field step
            //    that used to push a dangling connection forever).
            dispatch(api, {
                type: "addConnection",
                connection: {
                    id: "c-img-gen",
                    fromNodeId: img.id, fromPortId: `${img.id}-out-image`,
                    toNodeId: gen.id, toPortId: `${gen.id}-in-image`,
                },
            } as NodeGraphAction)

            // The native shadow accepted every push: no stale-shadow warning,
            // and the snapshot contains the extracted node AND the wire.
            expect(cap.warnings.filter((w) => w.includes("native rejected setGraph"))).toHaveLength(0)
            const handle = getRootGraphHandle()!
            expect(handle.listNodeIds()).toContain(img.id)
            expect(handle.listConnectionIds()).toContain("c-img-gen")

            // Move semantics variant: the flipbook's post-removal frame list
            // rides the same composite and must land in the pipeline's param
            // copy (the flipbookOp contract).
            const img2 = createGraphNode({ type: "image", x: 300, y: 400 })
            dispatch(api, {
                type: "extractFlipbookFrame",
                node: img2,
                flipbookNodeId: flipbook.id,
                frames: [{ id: "frame-b", hold: 1 }],
                activeFrame: 0,
            } as NodeGraphAction)
            expect(handle.listNodeIds()).toContain(img2.id)
        } finally {
            cap.restore()
        }
    })

    test("a node let go from a held input replaces its wire in the pipeline too", () => {
        // Usability pass: dragging Levels' held
        // input onto empty board makes an Image and wires it in. The graph
        // drops the old wire (removeConnectionId); the pipeline kept it, so
        // Levels went on showing the old source's picture.
        const source = createGraphNode({ type: "solidColor", x: 0, y: 0 })
        const levels = createGraphNode({ type: "levels", x: 400, y: 0 })
        const old = { id: "c-old", fromNodeId: source.id, fromPortId: `${source.id}-out-image`, toNodeId: levels.id, toPortId: `${levels.id}-in-image` }
        let api: HarnessApi | undefined
        mountTestHarness(<Harness initialGraph={{ nodes: [source, levels], connections: [old] }} onReady={(a) => { api = a }} />)
        flushAll()
        expect(!!api).toBe(true)
        if (!api) return
        const handle = getRootGraphHandle()!
        // Liveness: the held wire is in the pipeline.
        expect(handle.listConnectionIds()).toContain("c-old")
        const spawned = createGraphNode({ type: "image", x: 0, y: 300 })
        dispatch(api, {
            type: "addNodeWithConnection",
            node: spawned,
            connection: { id: "c-new", fromNodeId: spawned.id, fromPortId: `${spawned.id}-out-image`, toNodeId: levels.id, toPortId: `${levels.id}-in-image` },
            removeConnectionId: "c-old",
        } as NodeGraphAction)
        expect(api.graphRef.current.connections.map(c => c.id)).toEqual(["c-new"])
        expect(handle.listConnectionIds()).toContain("c-new")
        expect(handle.listConnectionIds()).not.toContain("c-old")
    })

    test("a clip deleted from under a Subgraph leaves the Monitor it fed nothing to play", async () => {
        // Usability pass: clip > Subgraph (Levels)
        // > Monitor; deleting the clip left the Monitor on its last frame. In
        // the pass the delete came after item 1's step in and out; here it
        // is the delete alone, through the real hook.
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        installChildGraphSyncProvider()
        let api: HarnessApi | undefined
        mountTestHarness(<Harness initialGraph={await clipThroughLevels(true)} onReady={(a) => { api = a }} />)
        flushAll()
        expect(!!api).toBe(true)
        if (!api) return
        await api.pipe.engine.execute()
        // Liveness: the Monitor has the clip to play.
        expect(await monitorVideo(api, json => json !== undefined) !== undefined).toBe(true)
        dispatch(api, { type: "removeNodes", nodeIds: ["proxy"] } as NodeGraphAction)
        await api.pipe.engine.execute()
        expect(await monitorVideo(api, json => json === undefined), "the Monitor's video after the clip went").toBe(undefined)
    })

    test("a clip deleted from under a filter leaves the Monitor it fed nothing to play", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        let api: HarnessApi | undefined
        mountTestHarness(<Harness initialGraph={await clipThroughLevels(false)} onReady={(a) => { api = a }} />)
        flushAll()
        expect(!!api).toBe(true)
        if (!api) return
        await api.pipe.engine.execute()
        expect(await monitorVideo(api, json => json !== undefined) !== undefined).toBe(true)
        dispatch(api, { type: "removeNodes", nodeIds: ["proxy"] } as NodeGraphAction)
        await api.pipe.engine.execute()
        expect(await monitorVideo(api, json => json === undefined), "the Monitor's video after the clip went").toBe(undefined)
    })

    test("a Frames (imageArray) wire triggers the pristine auto-import hook", () => {
        const baker = createGraphNode({ type: "frameBaker", x: 0, y: 0 })
        const fb = createGraphNode({ type: "flipbook", x: 600, y: 0 })
        const autoImports: string[] = []
        let api: HarnessApi | undefined
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [baker, fb], connections: [] }}
                onReady={(a) => { api = a }}
                autoImportSpy={(nodeId) => autoImports.push(nodeId)}
            />,
        )
        flushAll()
        expect(!!api).toBe(true)
        if (!api) return
        dispatch(api, {
            type: "addConnection",
            connection: {
                id: "c-bake-fb",
                fromNodeId: baker.id, fromPortId: `${baker.id}-out-frames`,
                toNodeId: fb.id, toPortId: `${fb.id}-in-frames`,
            },
        } as NodeGraphAction)
        expect(autoImports).toEqual([fb.id])
    })

    test("importFlipbookFrames lands dims + frames in the pipeline mirror atomically", () => {
        const baker = createGraphNode({ type: "frameBaker", x: 0, y: 0 })
        const fb = createGraphNode({ type: "flipbook", x: 600, y: 0 })
        const paramWrites: Array<{ nodeId: string; params: Record<string, unknown> }> = []
        let api: HarnessApi | undefined
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [baker, fb], connections: [] }}
                onReady={(a) => { api = a }}
                paramSpy={(nodeId, params) => paramWrites.push({ nodeId, params })}
            />,
        )
        flushAll()
        expect(!!api).toBe(true)
        if (!api) return
        dispatch(api, {
            type: "importFlipbookFrames",
            nodeId: fb.id,
            frames: [{ id: "fr-1", hold: 1 }, { id: "fr-2", hold: 2 }],
            width: 320, height: 240,
            importedSourceRevision: 777,
        } as NodeGraphAction)
        const w = paramWrites.find(x => x.nodeId === fb.id && x.params.frames)
        expect(!!w).toBe(true)
        expect(w!.params.width).toBe(320)
        expect(w!.params.height).toBe(240)
        expect(w!.params.importedSourceRevision).toBe(777)
        expect((w!.params.frames as Array<{ id: string }>).length).toBe(2)
    })
})

// The reported field symptom was "pressing Publish does nothing, no feedback".
// The button's own emit is covered in publish-node.test; this pins the OTHER
// half, that the real hook's action switch routes it to the handler. A missing
// case here is invisible everywhere else.
describe("publish button routing (real hook)", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
    })
    afterEach(disposeHarnessPipes)

    test("nodeButtonPress on a publish node reaches handlePublishFromNode", () => {
        const publishNode = createGraphNode({ type: "publish", x: 0, y: 0 })
        const pressed: string[] = []
        let api: HarnessApi | undefined
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [publishNode], connections: [] }}
                onReady={(a) => { api = a }}
                publishSpy={(id) => { pressed.push(id) }}
            />,
        )
        flushAll()
        expect(api).toBeTruthy()

        dispatch(api!, {
            type: "nodeButtonPress",
            nodeId: publishNode.id,
            nodeType: "publish",
            buttonKey: "publishButton",
        } as NodeGraphAction)

        expect(pressed).toEqual([publishNode.id])
    })

    test("a different button on the same node does not trigger a publish", () => {
        const publishNode = createGraphNode({ type: "publish", x: 0, y: 0 })
        const pressed: string[] = []
        let api: HarnessApi | undefined
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [publishNode], connections: [] }}
                onReady={(a) => { api = a }}
                publishSpy={(id) => { pressed.push(id) }}
            />,
        )
        flushAll()
        dispatch(api!, {
            type: "nodeButtonPress",
            nodeId: publishNode.id,
            nodeType: "publish",
            buttonKey: "somethingElse",
        } as NodeGraphAction)
        expect(pressed).toEqual([])
    })

    test("a member move hands the Frames' re-expressed keys to the raster (#997)", () => {
        // A group with keys moved between two Keyframes Frames: its track
        // leaves f and joins f2. The raster reads both from the pipeline.
        const keys = (tracks: Record<string, unknown>) => ({ fps: 10, duration: 1, playhead: 0, tracks })
        const f = { ...createGraphNode({ type: "vectorFrame", x: 0, y: 0 }), id: "f" }
        const f2 = { ...createGraphNode({ type: "vectorFrame", x: 600, y: 0 }), id: "f2" }
        f.params = { ...f.params, keyframes: keys({ g: { rotation: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } }) }
        f2.params = { ...f2.params, keyframes: keys({}) }
        const graph = {
            nodes: [f, f2], connections: [],
            annotations: {
                strokes: [],
                paths: [{ id: "p", anchors: [{ x: 10, y: 10, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }, { x: 40, y: 10, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }, { x: 40, y: 40, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "f", parentId: "g", order: 0 }],
                groups: [{ id: "g", frameId: "f", order: 0 }],
            },
        } as unknown as Graph
        const paramWrites: { nodeId: string; params: Record<string, unknown> }[] = []
        let api: HarnessApi | undefined
        mountTestHarness(<Harness initialGraph={graph} onReady={(a) => { api = a }} paramSpy={(nodeId, params) => paramWrites.push({ nodeId, params })} />)
        flushAll()
        dispatch(api!, { type: "moveVectorItemsToFrames", items: [{ kind: "group", id: "g", frameId: "f2" }] } as NodeGraphAction)
        const last = (id: string) => [...paramWrites].reverse().find(w => w.nodeId === id && "keyframes" in w.params)?.params.keyframes as { tracks: Record<string, unknown> } | undefined
        expect(last("f2") !== undefined && "g" in last("f2")!.tracks).toBe(true)
        expect(last("f") !== undefined && !("g" in last("f")!.tracks)).toBe(true)
    })
})

describe("an Effect node wired into a Scene (real hook)", () => {
    afterEach(() => {
        disposeHarnessPipes()
        releaseAllScenes()
        releaseAllEffects()
    })

    test("an edit in the Effect node re-runs the Scene with the new effect; the preview's time moving does not", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const fx = createGraphNode({ type: "effect", id: "fx", x: 0, y: 0 })
        const stage = createGraphNode({ type: "scene", id: "stage", x: 400, y: 0 })
        const graph: Graph = {
            nodes: [fx, stage],
            connections: [{ id: "w", fromNodeId: "fx", fromPortId: portOf(fx, "out-effect", true), toNodeId: "stage", toPortId: portOf(stage, "in-object-1", false) }],
        }
        expect(effectForNode("fx")).toBeDefined()
        expect(effectOpStep(null, "fx", { op: "preset", name: "Fireball" })).not.toBeNull()
        let api: HarnessApi | undefined
        mountTestHarness(<Harness initialGraph={graph} onReady={(a) => { api = a }} />)
        flushAll()
        expect(!!api).toBe(true)
        if (!api) return
        await api.pipe.engine.execute()
        const scene = peekSceneForNode("stage")!
        // Liveness: the wire stood the effect in the scene.
        expect(magerie.scene!.objects(scene)!.map(r => r.effect?.kind)).toEqual(["wired"])
        const revision = () => magerie.scene!.info(scene)!.revision

        const before = revision()
        expect(effectOpStep(null, "fx", { op: "set", part: "Core", field: "rate", value: 60 })).not.toBeNull()
        flushAll()
        await api.pipe.engine.execute()
        expect(revision(), "the Scene took the edited effect").toBeGreaterThan(before)

        const played = revision()
        expect(effectOpStep(null, "fx", { op: "time", at: 0.5 })).not.toBeNull()
        flushAll()
        await api.pipe.engine.execute()
        expect(revision(), "a preview's time is no edit").toBe(played)
    })

    test("a wired object takes its node's name, and a rename re-runs only the Scene; an unnamed node stays its port's; an undo names it back (F2)", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const body = createGraphNode({ type: "mesh", id: "body", x: 0, y: 0, label: "Body" })
        const plain = createGraphNode({ type: "mesh", id: "plain", x: 0, y: 200 })
        const fx = createGraphNode({ type: "effect", id: "fx", x: 0, y: 400 })
        const stage = createGraphNode({ type: "scene", id: "stage", x: 400, y: 0 })
        // A board around them: a chain of filters a rename must not run.
        const chain: GraphNode[] = [createGraphNode({ type: "noise", id: "n0", x: 0, y: 600 })]
        for (let i = 1; i <= 12; i++) chain.push(createGraphNode({ type: "blur", id: `b${i}`, x: 200 * i, y: 600 }))
        const links = chain.slice(1).map((n, i) => ({ id: `c${i}`, fromNodeId: chain[i].id, fromPortId: portOf(chain[i], "out-image", true), toNodeId: n.id, toPortId: portOf(n, "in-image", false) }))
        const graph: Graph = {
            nodes: [body, plain, fx, stage, ...chain],
            connections: [
                { id: "w1", fromNodeId: "body", fromPortId: portOf(body, "out-mesh", true), toNodeId: "stage", toPortId: portOf(stage, "in-object-1", false) },
                { id: "w2", fromNodeId: "plain", fromPortId: portOf(plain, "out-mesh", true), toNodeId: "stage", toPortId: portOf(stage, "in-object-2", false) },
                { id: "w3", fromNodeId: "fx", fromPortId: portOf(fx, "out-effect", true), toNodeId: "stage", toPortId: portOf(stage, "in-object-3", false) },
                ...links,
            ],
        }
        expect(effectForNode("fx")).toBeDefined()
        expect(effectOpStep(null, "fx", { op: "preset", name: "Fireball" })).not.toBeNull()
        let api: HarnessApi | undefined
        mountTestHarness(<Harness initialGraph={graph} onReady={(a) => { api = a }} />)
        flushAll()
        expect(!!api).toBe(true)
        if (!api) return
        await api.pipe.engine.execute()
        const scene = peekSceneForNode("stage")!
        const names = () => magerie.scene!.objects(scene)!.map(r => r.name)
        // Each node that ran (not a cache hit), counted.
        const ran: string[] = []
        const off = api.pipe.engine.on<NodeExecutionResult>("nodeComplete", (r) => { if (!r.fromCache) ran.push(r.nodeId) })
        const runs = () => ran.length
        // The person's name, an unnamed mesh its port's, an unnamed effect its own.
        expect(names()).toEqual(["Body", "Object 2", "Fireball"])

        const info = magerie.scene!.info(scene)!
        const before = runs()
        dispatch(api, { type: "renameNode", nodeId: "body", label: "Hero", previousLabel: "Body" })
        await api.pipe.engine.execute()
        expect(names()).toEqual(["Hero", "Object 2", "Fireball"])
        expect(ran.slice(before), "the Scene alone ran: no mesh, no filter").toEqual(["stage"])
        const renamed = magerie.scene!.info(scene)!
        expect(renamed.contentRevision, "nothing rebuilt").toBe(info.contentRevision)
        expect(renamed.revision, "a save keeps the name").toBeGreaterThan(info.revision)

        // A node no Scene reads: nothing runs.
        const quiet = runs()
        dispatch(api, { type: "renameNode", nodeId: "b6", label: "Soft", previousLabel: "Blur" })
        await api.pipe.engine.execute()
        expect(ran.slice(quiet)).toEqual([])

        // The effect named: its node's name; the type's own name again: unnamed.
        dispatch(api, { type: "renameNode", nodeId: "fx", label: "Left Fire", previousLabel: "Effect" })
        dispatch(api, { type: "renameNode", nodeId: "body", label: "Mesh", previousLabel: "Hero" })
        await api.pipe.engine.execute()
        expect(names()).toEqual(["Object 1", "Object 2", "Left Fire"])

        // An undo is the old graph again: the old name with it.
        dispatch(api, { type: "setGraph", graph })
        await api.pipe.engine.execute()
        expect(names()).toEqual(["Body", "Object 2", "Fireball"])
        off()
    })
})
