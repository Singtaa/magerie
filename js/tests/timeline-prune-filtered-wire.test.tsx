// A managed Timeline wire exists because a clip uses it (#410 r7): deleting a
// source's last clip drops its wire. A filtered video (a Subgraph or filter
// fed a video, #1060) plays under its own guid (filteredSourceGuid), which
// only its published video names, so the prune never saw it: deleting the
// filtered clip left its wire behind. The prune reads what each wired node
// publishes, through the Timeline, and a clip still uses a wire it plays by
// its base guid (a filter added above a placed clip keeps it).

import React from "react"
import { describe, test, expect, mountTestHarness, getRect, getText, settle, pointerSequence, pressKey, flushAll } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode, convertSelectionToSubgraph } from "../src/node-graph"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { encodeRegionRef, filteredSourceGuid } from "../src/video"
import type { VideoCompositionDesc } from "../src/video"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph/types"

type Action = NodeGraphAction & { paramKey?: string; connectionIds?: string[] }

const PATH = "/nope/prune-filtered.mp4"
const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id
const nodeOf = (g: Graph, id: string) => g.nodes.find(n => n.id === id)!
const short = (nodeId: string, portId: string) => portId.slice(nodeId.length + 1)

interface Board { graph: Graph; sg: string; desc: VideoCompositionDesc; filtered: string }

/** Clip A > Subgraph(Invert) > Invert "after", as Convert to Subgraph makes
 *  it, and a Timeline: the Subgraph's video wired in managed on port 2, the
 *  raw clip on port 1 when `raw`. `clips` per lane, "F" for the filtered
 *  guid. */
function board(raw: boolean, lanes: Array<Array<[string, "gA" | "F"]>>): Board {
    const vp = createGraphNode({
        type: "videoProxy", id: "vp", x: 40, y: 560, label: "Clip A",
        params: { sourcePath: PATH, sourceGuid: "gA", duration: 2, fps: 8, width: 64, height: 48, hasAudio: false, codec: "avc1" },
    })
    const inner = createGraphNode({ type: "invert", id: "inner", x: 340, y: 560 })
    const after = createGraphNode({ type: "invert", id: "after", x: 640, y: 560 })
    const grouped = convertSelectionToSubgraph({
        nodes: [vp, inner, after],
        connections: [
            { id: generateConnectionId(), fromNodeId: "vp", fromPortId: portOf(vp, "out-video", true), toNodeId: "inner", toPortId: portOf(inner, "in-image", false) },
            { id: generateConnectionId(), fromNodeId: "inner", fromPortId: portOf(inner, "out-image", true), toNodeId: "after", toPortId: portOf(after, "in-image", false) },
        ],
    }, new Set(["inner"]))
    if (!grouped) throw new Error("group")
    const sg = grouped.wrapperId
    const wrapper = nodeOf(grouped.graph, sg)
    wrapper.x = 340
    wrapper.y = 560
    const inPort = wrapper.inputs.find(p => p.type === "image")!.id
    const outPort = wrapper.outputs.find(p => p.type === "image")!.id
    const desc: VideoCompositionDesc = {
        schemaVersion: 2, width: 64, height: 48, fps: 8, duration: 2,
        tracks: [{ clips: [{ sourceRef: { path: PATH, guid: "gA", hasAudio: false }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
        filters: [{ ref: encodeRegionRef({ g: "board", in: [[sg, short(sg, inPort)]], out: [sg, short(sg, outPort)] }) }],
    } as never
    const filtered = filteredSourceGuid("gA", desc)

    const vt = createGraphNode({ type: "videoTimeline", id: "vt1", x: 40, y: 60, label: "Timeline" })
    vt.width = 520
    vt.params = {
        ...(vt.params as Record<string, unknown>), width: 64, height: 48, fps: 8,
        tracks: lanes.map(clips => ({
            clips: clips.map(([id, g], i) => ({ id, sourceGuid: g === "F" ? filtered : "gA", timelineStart: i * 1.2, duration: 1, sourceIn: 0, speed: 1 })),
        })),
    } as never
    const wires = [
        ...(raw ? [{ id: "w-raw", fromNodeId: "vp", fromPortId: portOf(vp, "out-video", true), toNodeId: "vt1", toPortId: portOf(vt, "in-video-1", false), managed: true }] : []),
        { id: "w-fed", fromNodeId: sg, fromPortId: outPort, toNodeId: "vt1", toPortId: portOf(vt, "in-video-2", false), managed: true },
    ]
    return { graph: { nodes: [...grouped.graph.nodes, vt], connections: [...grouped.graph.connections, ...wires] }, sg, desc, filtered }
}

const clipCount = () => { try { return getText("timeline-debug-clipcount-vt1") } catch { return "" } }
const selectedClip = () => { try { return getText("timeline-debug-selected-vt1") } catch { return "" } }
const exists = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }

/** Mounts the board with both sources published, presses `clipId`, then
 *  Delete; returns every action. */
async function deleteClip(b: Board, clipId: string): Promise<Action[]> {
    magerie.setWindowSize(1400, 900)
    const store = new PlaybackStore()
    store.update(createEmptyPlaybackSnapshot())
    const vpDesc = { ...b.desc, filters: undefined }
    store.update({ ...store.getSnapshot(), nodeVideoOutputs: new Map([["vp", JSON.stringify(vpDesc)], [b.sg, JSON.stringify(b.desc)]]) })
    const actions: Action[] = []
    mountTestHarness(<NodeGraphWithProviders initialGraph={b.graph} playbackStore={store} onAction={(a) => actions.push(a as Action)} />)
    await settle(`exists('timeline-clip-${clipId}')`, () => exists(`timeline-clip-${clipId}`), { budgetMs: 3000 })
    const before = clipCount()
    const r = getRect(`timeline-clip-${clipId}`)
    pointerSequence([
        { type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 },
        { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 },
    ])
    flushAll()
    expect(selectedClip()).toBe(clipId)
    pressKey("Delete", "Delete")
    await settle("the clip is gone", () => clipCount() === String(Number(before) - 1), { budgetMs: 2000 })
    return actions
}
const removed = (actions: Action[]) => actions.filter(a => a.type === "removeConnections").flatMap(a => a.connectionIds ?? [])

describe("Timeline managed-wire prune: a filtered video (#1060)", () => {
    test("deleting the filtered clip drops the Subgraph's wire and keeps the raw one", async () => {
        const actions = await deleteClip(board(true, [[["c1", "gA"]], [["c2", "F"]]]), "c2")
        expect(removed(actions)).toEqual(["w-fed"])
    })

    test("control: deleting the raw clip drops the raw wire and keeps the filtered one", async () => {
        const actions = await deleteClip(board(true, [[["c1", "gA"]], [["c2", "F"]]]), "c1")
        expect(removed(actions)).toEqual(["w-raw"])
    })

    test("control: a clip placed before the filter (its base guid) still uses the filtered wire", async () => {
        const actions = await deleteClip(board(false, [[["c1", "gA"], ["c2", "gA"]]]), "c2")
        // Liveness: the delete committed the tracks the prune reads.
        expect(actions.some(a => a.type === "paramChange" && a.paramKey === "tracks")).toBe(true)
        expect(removed(actions)).toEqual([])
    })
})
