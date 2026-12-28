// A filtered video dropped on a Timeline lane:
// a Subgraph or filter fed a video makes a video of its own on the way,
// which no node upstream holds. The drop wires the dropped output to the next
// free video port and places the clip under the guid that output's published
// video names (filteredSourceGuid), so the lane plays it filtered even beside
// the raw clip. Before, the walk to a holder stopped at the filter's image
// input and the drop did nothing, with no message.

import React, { useEffect } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, getRect, getText, settle, pointerSequence, skip, missing, repoPath, advanceFrames, flushAll, expectElement, auditLayout } from "./framework"
import { NodeGraphWithProviders, dragPortTo } from "./node-graph-utils"
import { createGraphNode, convertSelectionToSubgraph, installChildGraphSyncProvider, isUndoableAction } from "../src/node-graph"
import { planTimelineDrop, TIMELINE_CHROME } from "../src/node-graph/videoNodeShared"
import { PlaybackStore, createEmptyPlaybackSnapshot, toExecutableNodes, usePipeline } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { encodeRegionRef, filteredSourceGuid } from "../src/video"
import type { VideoCompositionDesc } from "../src/video"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph/types"

type Action = NodeGraphAction & { paramKey?: string; value?: unknown; connection?: { fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string; managed?: boolean } }

const PATH = "/nope/fed-drop.mp4"
const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id
const nodeOf = (g: Graph, id: string) => g.nodes.find(n => n.id === id)!
const short = (nodeId: string, portId: string) => portId.slice(nodeId.length + 1)

/** Clip A > Subgraph(Invert) > Invert "after", as Convert to Subgraph makes
 *  it: the Subgraph's slots are image slots, fed a video. */
function fedBoard(): { graph: Graph; sg: string; inPort: string; outPort: string } {
    const vp = createGraphNode({
        type: "videoProxy", id: "vp", x: 40, y: 460, label: "Clip A",
        params: { sourcePath: PATH, sourceGuid: "gA", duration: 2, fps: 8, width: 64, height: 48, hasAudio: false, codec: "avc1" },
    })
    const inner = createGraphNode({ type: "invert", id: "inner", x: 340, y: 460 })
    const after = createGraphNode({ type: "invert", id: "after", x: 640, y: 460 })
    const flat: Graph = {
        nodes: [vp, inner, after],
        connections: [
            { id: generateConnectionId(), fromNodeId: "vp", fromPortId: portOf(vp, "out-video", true), toNodeId: "inner", toPortId: portOf(inner, "in-image", false) },
            { id: generateConnectionId(), fromNodeId: "inner", fromPortId: portOf(inner, "out-image", true), toNodeId: "after", toPortId: portOf(after, "in-image", false) },
        ],
    }
    const grouped = convertSelectionToSubgraph(flat, new Set(["inner"]))
    if (!grouped) throw new Error("group")
    const sg = grouped.wrapperId
    const wrapper = nodeOf(grouped.graph, sg)
    wrapper.x = 340
    wrapper.y = 460
    const inPort = wrapper.inputs.find(p => p.type === "image")?.id
    const outPort = wrapper.outputs.find(p => p.type === "image")?.id
    if (!inPort || !outPort) throw new Error(`the wrapper's slots: ${JSON.stringify([wrapper.inputs, wrapper.outputs])}`)
    return { graph: grouped.graph, sg, inPort, outPort }
}

type Lanes = Array<{ clips: Array<{ id: string; sourceGuid: string; timelineStart: number; duration: number; sourceIn: number; speed: number }> }>
/** Two lanes; lane 1 holds the raw clip. */
const twoLanes = (): Lanes => [{ clips: [{ id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 }] }, { clips: [] }]

/** `tracks` on a Timeline, the raw clip wired as a drop wires it. */
function withTimeline(g: Graph, tracks: Lanes = twoLanes()): { graph: Graph; vt: GraphNode } {
    const vt = createGraphNode({ type: "videoTimeline", id: "vt1", x: 40, y: 60, label: "Timeline" })
    vt.width = 520
    vt.params = {
        ...(vt.params as Record<string, unknown>), width: 64, height: 48, fps: 8,
        tracks,
    } as never
    const vp = nodeOf(g, "vp")
    const raw = { id: generateConnectionId(), fromNodeId: "vp", fromPortId: portOf(vp, "out-video", true), toNodeId: "vt1", toPortId: portOf(vt, "in-video-1", false), managed: true }
    return { graph: { nodes: [...g.nodes, vt], connections: [...g.connections, raw] }, vt }
}

const rawDesc = (): VideoCompositionDesc => ({
    schemaVersion: 2, width: 64, height: 48, fps: 8, duration: 2,
    tracks: [{ clips: [{ sourceRef: { path: PATH, guid: "gA", hasAudio: false }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
} as never)

/** What the engine publishes for the Subgraph's output: the clip plus the
 *  region step from the slot it enters to the slot it leaves. */
function fedDesc(sg: string, inPort: string, outPort: string): VideoCompositionDesc {
    return { ...rawDesc(), filters: [{ ref: encodeRegionRef({ g: "board", in: [[sg, short(sg, inPort)]], out: [sg, short(sg, outPort)] }) }] }
}

function publish(store: PlaybackStore, outputs: Array<[string, VideoCompositionDesc]>): void {
    store.update({ ...store.getSnapshot(), nodeVideoOutputs: new Map(outputs.map(([id, d]) => [id, JSON.stringify(d)])) })
}

const clipCount = () => { try { return getText("timeline-debug-clipcount-vt1") } catch { return "" } }
const toast = () => { try { return getText("timeline-toast-text-vt1") } catch { return "" } }
function lastTracks(actions: Action[]): Array<{ clips: Array<{ sourceGuid: string; duration: number }> }> {
    return (actions.filter(a => a.type === "paramChange" && a.paramKey === "tracks").pop()?.value ?? []) as never
}
const guidsByLane = (actions: Action[]) => lastTracks(actions).map(t => t.clips.map(c => c.sourceGuid))

/** kind, then for a "fed" plan the node and port it wires and its length. */
function planOf(plan: unknown): string {
    const p = plan as { kind?: string; source?: { id: string }; node?: { id: string }; portId?: string; durationSec?: number } | null
    if (!p) return "none"
    if (p.kind === "clip") return `clip:${p.source?.id}`
    if (p.kind === "fed") return `fed:${p.node?.id}/${p.portId}/${p.durationSec}`
    return p.kind ?? "none"
}

describe("Timeline drop of a filtered video: the plan (usability item 10)", () => {
    test("control: the clip's own video is a clip of its guid", () => {
        const { graph } = fedBoard()
        expect(planOf(planTimelineDrop("vp", "video", graph.nodes, graph.connections, portOf(nodeOf(graph, "vp"), "out-video", true)))).toBe("clip:vp")
    })

    test("a Subgraph fed a video is its own source: the drop wires its output", () => {
        const { graph, sg, outPort } = fedBoard()
        expect(planOf(planTimelineDrop(sg, "video", graph.nodes, graph.connections, outPort))).toBe(`fed:${sg}/${outPort}/2`)
    })

    test("control: an output no video feeds has no plan, so no ghost (#423)", () => {
        const { graph } = fedBoard()
        const lone = createGraphNode({ type: "invert", id: "lone", x: 0, y: 0 })
        const out = portOf(lone, "out-image", true)
        expect(planOf(planTimelineDrop("lone", "video", [...graph.nodes, lone], graph.connections, out))).toBe("none")
    })

    test("a filter after it on the board is one too", () => {
        const { graph } = fedBoard()
        const out = portOf(nodeOf(graph, "after"), "out-image", true)
        expect(planOf(planTimelineDrop("after", "video", graph.nodes, graph.connections, out))).toBe(`fed:after/${out}/2`)
    })
})

/** The board on the production pipeline, run once; reads its playback
 *  store's videos by node. */
async function pipelineVideos(graph: Graph): Promise<{ nodeVideoOutputs: () => Map<string, string> }> {
    let pipe: UsePipelineResult | null = null
    function Harness() {
        const p = usePipeline({ autoExecute: false, debounceMs: 0 })
        useEffect(() => {
            installChildGraphSyncProvider()
            p.setGraph(toExecutableNodes(graph.nodes), graph.connections)
            pipe = p
        }, [])
        return null
    }
    mountTestHarness(<Harness />)
    advanceFrames(3)
    flushAll()
    if (!pipe) throw new Error("harness")
    const ready = pipe as UsePipelineResult
    await ready.engine.execute()
    flushAll()
    return { nodeVideoOutputs: () => ready.playbackStore.getSnapshot().nodeVideoOutputs }
}

describe("Timeline drop of a filtered video: on the board (usability item 10)", () => {
    /** Drags the Subgraph's output onto the top lane and lets go. */
    async function dropOnLane(store: PlaybackStore, fed: ReturnType<typeof fedBoard>, tracks: Lanes = twoLanes()): Promise<{ actions: Action[]; vt: GraphNode }> {
        magerie.setWindowSize(1400, 900)
        const { graph, vt } = withTimeline(fed.graph, tracks)
        const actions: Action[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} playbackStore={store} onAction={(a) => actions.push(a as Action)} />)
        await settle("getRect('node-vt1').width > 0 && the Subgraph's", () => getRect("node-vt1").width > 0 && getRect(`node-${fed.sg}`).width > 0, { budgetMs: 3000 })
        expect(clipCount()).toBe(String(tracks.flatMap(t => t.clips).length))
        const r = getRect("node-vt1")
        const p = { x: r.x + TIMELINE_CHROME.gutterWidth + 120, y: r.y + TIMELINE_CHROME.rulerHeight + TIMELINE_CHROME.laneHeight * 0.5 }
        expect(dragPortTo(fed.sg, fed.outPort, p.x, p.y)).toBe(true)
        pointerSequence([{ type: "up", x: p.x, y: p.y }])
        return { actions, vt }
    }

    test("it wires the next free video port and places the filtered clip there", async () => {
        const store = new PlaybackStore()
        store.update(createEmptyPlaybackSnapshot())
        const fed = fedBoard()
        const desc = fedDesc(fed.sg, fed.inPort, fed.outPort)
        publish(store, [["vp", rawDesc()], [fed.sg, desc]])
        const { actions, vt } = await dropOnLane(store, fed)
        const { sg, outPort } = fed

        const added = actions.filter(a => a.type === "addConnection").map(a => `${a.connection!.fromNodeId}/${a.connection!.fromPortId}>${a.connection!.toPortId}:${a.connection!.managed === true}`)
        expect(added).toEqual([`${sg}/${outPort}>${portOf(vt, "in-video-2", false)}:true`])
        await settle("clipCount() === '2'", () => clipCount() === "2", { budgetMs: 2000 })
        const filtered = filteredSourceGuid("gA", desc)
        expect(filtered).not.toBe("gA")
        expect(guidsByLane(actions)).toEqual([["gA"], [filtered]])
        expect(lastTracks(actions)[1]?.clips[0]?.duration).toBe(2)
        expect(toast().startsWith("Rendering")).toBe(false)
    })

    test("when its video publishes later, the clip lands then, wired as it lands", async () => {
        const store = new PlaybackStore()
        store.update(createEmptyPlaybackSnapshot())
        publish(store, [["vp", rawDesc()]])
        const fed = fedBoard()
        const { actions } = await dropOnLane(store, fed)

        expect(actions.filter(a => a.type === "addConnection").length).toBe(0)
        expect(clipCount()).toBe("1")
        const desc = fedDesc(fed.sg, fed.inPort, fed.outPort)
        publish(store, [["vp", rawDesc()], [fed.sg, desc]])
        await settle("clipCount() === '2'", () => clipCount() === "2", { budgetMs: 2000 })
        expect(guidsByLane(actions)).toEqual([["gA"], [filteredSourceGuid("gA", desc)]])
        expect(actions.filter(a => a.type === "addConnection").map(a => (a as { connection: { fromNodeId: string } }).connection.fromNodeId)).toEqual([fed.sg])
    })

    // A wait that ends without a clip says so clear of the title pill and
    // leaves no wire and no undo step.
    test("when nothing publishes, the toast says no clip, clear of the title pill, and the drop leaves no wire and no undo step", async () => {
        const store = new PlaybackStore()
        store.update(createEmptyPlaybackSnapshot())
        publish(store, [["vp", rawDesc()]])
        const fed = fedBoard()
        const { actions } = await dropOnLane(store, fed)

        // Liveness: the wait ran its course; then nothing came of it.
        await settle("the no-video toast", () => toast().endsWith("has no video yet, so no clip was placed."), { budgetMs: 5000 })
        expect(clipCount()).toBe("1")
        // Nothing for Cmd+Z: no wire was made, so none can come back.
        expect(actions.filter(a => a.type === "addConnection" || a.type === "removeConnections").length).toBe(0)
        expect(actions.filter(isUndoableAction).length).toBe(0)

        const t = getRect("timeline-toast-text-vt1")
        const pill = getRect("node-title-pill-vt1")
        const over = t.x < pill.x + pill.width && pill.x < t.x + t.width && t.y < pill.y + pill.height && pill.y < t.y + t.height
        expect(over).toBe(false)
        expectElement("timeline-toast-text-vt1").toBeVisible()
        expectElement("timeline-toast-text-vt1").toMeetWCAG("AA")
        expectElement("timeline-toast-text-vt1").toNotBeTruncated()
        expect(auditLayout("node-graph").filter(i => i.severity === "error" && JSON.stringify(i).includes("timeline-toast"))).toHaveLength(0)

        // The toast's timer goes with the Timeline: none is left when the
        // board unmounts (#897).
        const hideTimers = () => magerie.getActivityCounters()!.pendingTimers.filter(p => p.name === "hideTimelineToast").length
        const shown = hideTimers()
        mountTestHarness(<View />)
        expect(`shown: ${shown}, left: ${hideTimers()}`).toBe("shown: 1, left: 0")
    })

    // A usability pass's board: lanes 1 and 2 hold the raw clip with
    // sound; lane 3, the top, is empty. The videos are what the pipeline puts
    // in the playback store, the one the drop waits on.
    const threeLanes = (): Lanes => [
        { clips: [{ id: "c1", sourceGuid: "gA", timelineStart: 0.7, duration: 2, sourceIn: 0, speed: 1 }] },
        { clips: [{ id: "c2", sourceGuid: "gA", timelineStart: 1.6, duration: 2, sourceIn: 0, speed: 1 }] },
        { clips: [] },
    ]

    test("the Subgraph's video lands as a clip on the empty lane it was dropped on", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const fed = fedBoard()
        const vp = nodeOf(fed.graph, "vp")
        vp.params = { ...vp.params, sourcePath: repoPath("js/tests/fixtures/video/tiny-audio.mp4"), width: 64, height: 36, hasAudio: true }
        const published = (await pipelineVideos(fed.graph)).nodeVideoOutputs
        await settle("the clip's video in the store", () => published().has("vp"), { budgetMs: 2000 })
        const json = published().get(fed.sg)
        expect(json !== undefined).toBe(true)
        if (!json) return
        const desc = JSON.parse(json) as VideoCompositionDesc
        expect((desc.filters ?? []).length).toBe(1)
        const store = new PlaybackStore()
        store.update(createEmptyPlaybackSnapshot())
        store.update({ ...store.getSnapshot(), nodeVideoOutputs: new Map(published()) })
        const { actions, vt } = await dropOnLane(store, fed, threeLanes())

        const added = actions.filter(a => a.type === "addConnection").map(a => `${a.connection!.fromNodeId}>${a.connection!.toPortId}`)
        expect(added).toEqual([`${fed.sg}>${portOf(vt, "in-video-2", false)}`])
        await settle("clipCount() === '3'", () => clipCount() === "3", { budgetMs: 2000 })
        expect(guidsByLane(actions)).toEqual([["gA"], ["gA"], [filteredSourceGuid("gA", desc)]])
    })
})
