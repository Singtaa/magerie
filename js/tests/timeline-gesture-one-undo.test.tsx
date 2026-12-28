// One Timeline gesture is one undo step. A managed Timeline wire is there
// because a clip uses it, so the wire a drop makes and the clip it places go
// back together on one Cmd+Z, and a delete that leaves a source with no clip
// brings the clip and its wire back together. Each gesture below runs on
// useGraphActions, the history the app keeps, through the real pointer, menu
// and key handlers.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, mountTestHarness, getRect, getText, settle, pointerSequence, pressKey, flushAll, drag, click, rightClick, elementExists, skip, missing } from "./framework"
import { NodeGraphWithProviders, dragPortTo, releaseDrag } from "./node-graph-utils"
import { createGraphNode, convertSelectionToSubgraph, useGraphActions } from "../src/node-graph"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { encodeRegionRef, filteredSourceGuid, stillGuidForPort } from "../src/video"
import type { VideoCompositionDesc } from "../src/video"
import { ContextMenuProvider } from "../src/components"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph/types"

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id
const nodeOf = (g: Graph, id: string) => g.nodes.find(n => n.id === id)!
const short = (nodeId: string, portId: string) => portId.slice(nodeId.length + 1)

interface Api { undo: () => boolean; graph: () => Graph; actions: NodeGraphAction[] }
let api: Api | null = null

/** The app's history (useGraphActions) under the board, as GraphContentArea
 *  wires it: NodeGraph shares the ledger and renders what it holds. */
function Harness({ initial, store }: { initial: Graph; store: PlaybackStore }) {
    const { graph, handleAction, actionLog, undo, getGraph } = useGraphActions(initial)
    const actions = useRef<NodeGraphAction[]>([])
    useEffect(() => { api = { undo, graph: getGraph, actions: actions.current } }, [])
    return (
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} actionLog={actionLog} playbackStore={store}
                onAction={(a) => { actions.current.push(a); handleAction(a) }} />
        </ContextMenuProvider>
    )
}

function timeline(tracks: unknown = [{ clips: [] }, { clips: [] }]): GraphNode {
    const vt = createGraphNode({ type: "videoTimeline", x: 40, y: 60, id: "vt1", label: "Timeline" })
    vt.width = 520
    vt.params = { ...(vt.params as Record<string, unknown>), tracks, width: 1280, height: 720, fps: 30 } as never
    return vt
}

function proxy(x = 40, y = 520): GraphNode {
    return createGraphNode({
        type: "videoProxy", id: "vp", x, y, label: "Clip A",
        params: { sourcePath: "/nope/one-undo.mp4", sourceGuid: "gA", duration: 2, fps: 8, width: 64, height: 48, hasAudio: false, codec: "avc1" },
    })
}

const rawDesc = (guid = "gA"): VideoCompositionDesc => ({
    schemaVersion: 2, width: 64, height: 48, fps: 8, duration: 2,
    tracks: [{ clips: [{ sourceRef: { path: `/nope/${guid}.mp4`, guid, hasAudio: false }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
} as never)

function publish(store: PlaybackStore, outputs: Array<[string, VideoCompositionDesc]>): void {
    store.update({ ...store.getSnapshot(), nodeVideoOutputs: new Map(outputs.map(([id, d]) => [id, JSON.stringify(d)])) })
}

function emptyStore(): PlaybackStore {
    const store = new PlaybackStore()
    store.update(createEmptyPlaybackSnapshot())
    return store
}

async function mount(graph: Graph, store = emptyStore()): Promise<{ store: PlaybackStore; a: Api }> {
    magerie.setWindowSize(1400, 900)
    api = null
    mountTestHarness(<Harness initial={graph} store={store} />)
    await settle("the Timeline is up", () => api !== null && getRect("node-vt1").width > 0, { budgetMs: 3000 })
    return { store, a: api! }
}

/** The Timeline's top lane, `x` px into it. */
function topLane(x = 120): { x: number; y: number } {
    const r = getRect("timeline-lane-vt1-0")
    return { x: r.x + x, y: r.y + r.height / 2 }
}

function dropWire(nodeId: string, portId: string, at = topLane()): void {
    expect(dragPortTo(nodeId, portId, at.x, at.y)).toBe(true)
    pointerSequence([{ type: "up", x: at.x, y: at.y }])
}

const clips = (g: Graph) => ((nodeOf(g, "vt1").params as { tracks?: Array<{ clips: Array<{ id: string; sourceGuid: string; signalBindings?: unknown[] }> }> }).tracks ?? []).flatMap(t => t.clips)
const wiresFrom = (g: Graph, from: string) => g.connections.filter(c => c.fromNodeId === from && c.toNodeId === "vt1")

/** The gesture made `guid`'s clip and `from`'s wire; one Cmd+Z takes both. */
async function oneUndoTakesBoth(a: Api, from: string, guid: string): Promise<void> {
    await settle(`a clip of ${guid}`, () => clips(a.graph()).some(c => c.sourceGuid === guid), { budgetMs: 3000 })
    expect(wiresFrom(a.graph(), from).length).toBe(1)
    expect(a.undo()).toBe(true)
    flushAll()
    expect(clips(a.graph()).some(c => c.sourceGuid === guid)).toBe(false)
    expect(wiresFrom(a.graph(), from).length).toBe(0)
}

/** A Timeline with one clip of the Proxy, on its managed wire. */
async function mountOneWiredClip(): Promise<Api> {
    const vp = proxy()
    const vt = timeline([{ clips: [{ id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }, { clips: [] }])
    const wired = { id: "w1", fromNodeId: "vp", fromPortId: portOf(vp, "out-video", true), toNodeId: "vt1", toPortId: portOf(vt, "in-video-1", false), managed: true }
    const store = emptyStore()
    publish(store, [["vp", rawDesc()]])
    const { a } = await mount({ nodes: [vp, vt], connections: [wired] }, store)
    await settle("the clip shows", () => getRect("timeline-clip-c1").width > 0, { budgetMs: 3000 })
    return a
}

/** The gesture took the last clip and so its wire; one Cmd+Z brings both. */
async function oneUndoBringsBack(a: Api): Promise<void> {
    await settle("the clip and its wire are gone", () => clips(a.graph()).length === 0 && wiresFrom(a.graph(), "vp").length === 0, { budgetMs: 2000 })
    expect(a.undo()).toBe(true)
    flushAll()
    expect(clips(a.graph()).map(c => c.id)).toEqual(["c1"])
    expect(wiresFrom(a.graph(), "vp").map(c => c.id)).toEqual(["w1"])
}

/** Click the open menu's item with this label; fails loudly if absent. */
function clickMenuItem(label: string): void {
    const seen: string[] = []
    for (let i = 0; i < 40; i++) {
        if (!elementExists(`context-menu-item-${i}-label`)) continue
        const text = getText(`context-menu-item-${i}-label`)
        seen.push(text)
        if (text === label) {
            click(`context-menu-item-${i}`)
            flushAll()
            return
        }
    }
    throw new Error(`no menu item "${label}" in [${seen.join(", ")}]`)
}

describe("one Timeline gesture is one undo step", () => {
    test("a rendered video's wire dropped on a lane: one Cmd+Z takes the clip and its wire", async () => {
        const { a } = await mount({ nodes: [proxy(), timeline()], connections: [] })
        dropWire("vp", portOf(proxy(), "out-video", true))
        await oneUndoTakesBoth(a, "vp", "gA")
    })

    test("a Video Proxy Alt-dragged onto a lane: one Cmd+Z takes the clip and its wire", async () => {
        const { a } = await mount({ nodes: [proxy(), timeline()], connections: [] })
        const vp = getRect("node-vp")
        const p = topLane()
        drag("node-vp", p.x - (vp.x + vp.width / 2), p.y - (vp.y + vp.height / 2), { modifiers: magerie.Modifier.Alt })
        await oneUndoTakesBoth(a, "vp", "gA")
    })

    test("an image's wire dropped on a lane (a still): one Cmd+Z takes the still and its wire", async () => {
        const img = createGraphNode({ type: "image", x: 40, y: 520, id: "img1", label: "Poster" })
        const { a } = await mount({ nodes: [img, timeline()], connections: [] })
        dropWire("img1", img.outputs.find(p => p.type === "image")!.id)
        await oneUndoTakesBoth(a, "img1", stillGuidForPort("in-image-1"))
    })

    test("an Image Alt-dragged onto a lane (a still): one Cmd+Z takes the still and its wire", async () => {
        const img = createGraphNode({ type: "image", x: 40, y: 520, id: "img1", label: "Poster" })
        const { a } = await mount({ nodes: [img, timeline()], connections: [] })
        const r = getRect("node-img1")
        const p = topLane()
        drag("node-img1", p.x - (r.x + r.width / 2), p.y - (r.y + r.height / 2), { modifiers: magerie.Modifier.Alt })
        await oneUndoTakesBoth(a, "img1", stillGuidForPort("in-image-1"))
    })

    test("a filtered video (a Subgraph fed a video) dropped on a lane: one Cmd+Z takes the clip and its wire", async () => {
        const vp = proxy(40, 640)
        const inner = createGraphNode({ type: "invert", id: "inner", x: 340, y: 640 })
        const after = createGraphNode({ type: "invert", id: "after", x: 640, y: 640 })
        const grouped = convertSelectionToSubgraph({
            nodes: [vp, inner, after],
            connections: [
                { id: generateConnectionId(), fromNodeId: "vp", fromPortId: portOf(vp, "out-video", true), toNodeId: "inner", toPortId: portOf(inner, "in-image", false) },
                { id: generateConnectionId(), fromNodeId: "inner", fromPortId: portOf(inner, "out-image", true), toNodeId: "after", toPortId: portOf(after, "in-image", false) },
            ],
        }, new Set(["inner"]))
        if (!grouped) throw new Error("group")
        const sg = grouped.wrapperId
        const w = nodeOf(grouped.graph, sg)
        w.x = 340
        w.y = 520
        const inPort = w.inputs.find(p => p.type === "image")!.id
        const outPort = w.outputs.find(p => p.type === "image")!.id
        const desc = { ...rawDesc(), filters: [{ ref: encodeRegionRef({ g: "board", in: [[sg, short(sg, inPort)]], out: [sg, short(sg, outPort)] }) }] } as VideoCompositionDesc
        const store = emptyStore()
        publish(store, [["vp", rawDesc()], [sg, desc]])
        const { a } = await mount({ nodes: [...grouped.graph.nodes, timeline()], connections: grouped.graph.connections }, store)
        dropWire(sg, outPort)
        await oneUndoTakesBoth(a, sg, filteredSourceGuid("gA", desc))
    })

    test("an unrendered Render's wire dropped on a lane: the clip lands with the render, and one Cmd+Z takes it and its wire", async () => {
        const vr = createGraphNode({ type: "videoRender", x: 40, y: 520, id: "vr1", label: "Rain" })
        vr.params = { ...(vr.params as Record<string, unknown>), durationSec: 3, fps: 24, assetRef: "", sourceGuid: "" } as never
        const { store, a } = await mount({ nodes: [vr, timeline()], connections: [] })
        dropWire("vr1", portOf(vr, "out-video", true))
        publish(store, [["vr1", rawDesc("gRain")]])
        await oneUndoTakesBoth(a, "vr1", "gRain")
    })

    test("a moving picture dropped on a lane: once its made Render lands, one Cmd+Z takes the clip and its wire, the next the Render", async () => {
        if (!magerie.video?.capabilities?.().export) return skip(missing("video-export"))
        const time = createGraphNode({ type: "time", id: "time", x: 40, y: 520 })
        const noise = createGraphNode({ type: "noise", id: "noise", x: 300, y: 520, params: { width: 64, height: 48 } })
        const g: Graph = {
            nodes: [time, noise, timeline()],
            connections: [{ id: generateConnectionId(), fromNodeId: "time", fromPortId: portOf(time, "out-value", true), toNodeId: "noise", toPortId: portOf(noise, "in-param-offsetY", false) }],
        }
        const { store, a } = await mount(g)
        dropWire("noise", portOf(noise, "out-image", true))
        const made = a.actions.find(x => x.type === "addNodes") as Extract<NodeGraphAction, { type: "addNodes" }> | undefined
        const bake = made?.nodes[0]?.id
        expect(typeof bake).toBe("string")
        if (!bake) return
        publish(store, [[bake, rawDesc("gBake")]])
        await oneUndoTakesBoth(a, bake, "gBake")
        expect(a.graph().nodes.some(n => n.id === bake)).toBe(true)
        expect(a.undo()).toBe(true)
        flushAll()
        expect(a.graph().nodes.some(n => n.id === bake)).toBe(false)
    })

    test("deleting a source's last clip with the Delete key: one Cmd+Z brings the clip and its wire back", async () => {
        const a = await mountOneWiredClip()
        const r = getRect("timeline-clip-c1")
        pointerSequence([{ type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 }, { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 }])
        flushAll()
        pressKey("Delete", "Delete")
        await oneUndoBringsBack(a)
    })

    for (const item of ["Delete Clip", "Ripple Delete"]) {
        test(`${item} on a source's last clip (clip menu): one Cmd+Z brings the clip and its wire back`, async () => {
            const a = await mountOneWiredClip()
            rightClick("timeline-clip-c1")
            await settle("the clip menu", () => getRect("context-menu").width > 0, { budgetMs: 2000 })
            clickMenuItem(item)
            await oneUndoBringsBack(a)
        })
    }

    test("a signal's wire dropped on a clip: one Cmd+Z takes the binding and its wire", async () => {
        const cv = createGraphNode({ type: "curve", id: "cv1", x: 40, y: 520, label: "Animation Curve" })
        const vt = timeline([{ clips: [{ id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 4, sourceIn: 0, speed: 1 }] }])
        const { a } = await mount({ nodes: [cv, vt], connections: [] })
        await settle("the clip shows", () => getRect("timeline-clip-c1").width > 0, { budgetMs: 3000 })
        const to = getRect("timeline-clip-c1")
        expect(dragPortTo("cv1", portOf(cv, "out-signal", true), to.x + to.width / 2, to.y + to.height / 2)).toBe(true)
        releaseDrag(to.x + to.width / 2, to.y + to.height / 2)
        await settle("the clip is bound", () => (clips(a.graph())[0]?.signalBindings?.length ?? 0) > 0, { budgetMs: 3000 })
        expect(wiresFrom(a.graph(), "cv1").length).toBe(1)
        expect(a.undo()).toBe(true)
        flushAll()
        expect(clips(a.graph())[0]?.signalBindings?.length ?? 0).toBe(0)
        expect(wiresFrom(a.graph(), "cv1").length).toBe(0)
    })
})
