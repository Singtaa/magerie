// A Subgraph's video output dropped on a Timeline finds its holder (#873).
//
// A Subgraph carries a video output through an exported Clip Media inside it,
// fed by the node that holds the video (a Video Proxy, a rendered Image to
// Video). The Timeline drop found its source by following video wires on the
// board only, so it found no holder and refused the drop. It now asks
// walkUpstream along video wires, entering the Subgraph through the output
// dragged at any depth, and wires the clip from that output.
//
// Pinned, beside a Monitor on the board as the control:
//   - the plan: the clip held inside, one and two Subgraphs deep, wired from
//     the board Subgraph's output; a Clip Media on the board passes its
//     source through (the walk follows video inputs by type, not by an
//     "in-video" port id)
//   - the walk keeps to the output dragged: a Subgraph's input feeds only
//     the output it reaches
//   - on the board: the drop lands the holder's clip, wired from the
//     Subgraph's output, and the wire is not pruned as unused
//   - the Timeline's video carries the clip through the Subgraph

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, getRect, getText, settle, wallSleep, repoPath, pointerSequence } from "./framework"
import { NodeGraphWithProviders, dragPortTo } from "./node-graph-utils"
import { createGraphNode, convertSelectionToSubgraph, installChildGraphSyncProvider } from "../src/node-graph"
import { planTimelineDrop, TIMELINE_CHROME } from "../src/node-graph/videoNodeShared"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { generateConnectionId } from "../src/document"
import type { Graph, GraphNode } from "../src/node-graph/types"

function fixturePath(): string {
    return repoPath("js/tests/fixtures/video/ramp8-audio.mp4")
}

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id
const wire = (from: GraphNode, fromPort: string, to: GraphNode, toPort: string) => ({
    id: generateConnectionId(), fromNodeId: from.id, fromPortId: fromPort, toNodeId: to.id, toPortId: toPort,
})
function group(graph: Graph, ids: string[]): { graph: Graph; wrapperId: string } {
    const r = convertSelectionToSubgraph(graph, new Set(ids))
    if (!r) throw new Error("group")
    return { graph: r.graph, wrapperId: r.wrapperId }
}
const nodeOf = (g: Graph, id: string) => g.nodes.find(n => n.id === id)!
/** The Subgraph output reading `innerId`, when it is a video output. */
function videoOut(g: Graph, wrapperId: string, innerId: string): string | undefined {
    return nodeOf(g, wrapperId).outputs.find(p => p.type === "video" && p.id.endsWith(`-out-${innerId}`))?.id
}

/** The fixture as a probed Video Proxy: 2 s, 64x48 at 8 fps. */
function proxy(id: string, guid: string, x = 0, y = 0): GraphNode {
    return createGraphNode({
        type: "videoProxy", id, x, y,
        params: { sourcePath: fixturePath(), sourceGuid: guid, duration: 2, fps: 8, width: 64, height: 48, hasAudio: false, codec: "avc1" },
    })
}
/** An exported Clip Media: a Subgraph's video port. */
function clipMedia(id: string, x = 300, y = 0): GraphNode {
    const n = createGraphNode({ type: "clipMedia", id, x, y })
    n.exported = true
    return n
}

/** Video Proxy > Clip Media. Grouped, the Clip Media is the Subgraph's
 *  video output. */
function flatVideo(): Graph {
    const vp = proxy("vp", "gIn")
    const cm = clipMedia("cm")
    return { nodes: [vp, cm], connections: [wire(vp, portOf(vp, "out-video", true), cm, portOf(cm, "in-media", false))] }
}

/** The Subgraph holding the flat chain, and its video output. */
function groupedVideo(): { graph: Graph; wrapperId: string; out: string } {
    const one = group(flatVideo(), ["vp", "cm"])
    const out = videoOut(one.graph, one.wrapperId, "cm")
    if (!out) throw new Error("no video output")
    return { ...one, out }
}

type Plan = ReturnType<typeof planTimelineDrop<GraphNode>>
/** holder / board node wired / port wired / length. */
const planOf = (plan: Plan): string =>
    plan?.kind === "clip" ? `${plan.source.id}/${plan.wire?.node.id ?? "-"}/${plan.wire?.portId ?? "-"}/${plan.durationSec}` : `${plan?.kind}`

describe("Subgraph video drop: the plan", () => {
    test("control: a Monitor on the board resolves to the Video Proxy it shows", () => {
        const vp = proxy("vp", "gIn")
        const vm = createGraphNode({ type: "videoMonitor", id: "vm", x: 300, y: 0 })
        const conns = [wire(vp, portOf(vp, "out-video", true), vm, portOf(vm, "in-video", false))]
        expect(planOf(planTimelineDrop("vm", "video", [vp, vm], conns, portOf(vm, "out-video", true)))).toBe("vp/-/-/2")
    })

    test("a Clip Media on the board passes its Video Proxy through, by its input's type", () => {
        // The walk follows a wire into any video input. It used to match
        // "in-video" in the port id, which a Clip Media's "in-media" is not.
        const g = flatVideo()
        expect(planOf(planTimelineDrop("cm", "video", g.nodes, g.connections, portOf(nodeOf(g, "cm"), "out-media", true)))).toBe("vp/-/-/2")
    })

    test("inside a Subgraph, and two deep, the clip is the Proxy's, wired from the board Subgraph", () => {
        const one = groupedVideo()
        expect(planOf(planTimelineDrop(one.wrapperId, "video", one.graph.nodes, one.graph.connections, one.out)))
            .toBe(`vp/${one.wrapperId}/${one.out}/2`)

        // Two deep: the Subgraph's video feeds an exported Clip Media beside
        // it, and both are grouped.
        const cm2 = clipMedia("cm2", 600, 0)
        const inner = nodeOf(one.graph, one.wrapperId)
        const both: Graph = { nodes: [...one.graph.nodes, cm2], connections: [...one.graph.connections, wire(inner, one.out, cm2, portOf(cm2, "in-media", false))] }
        const two = group(both, [one.wrapperId, "cm2"])
        const out2 = videoOut(two.graph, two.wrapperId, "cm2")
        // Liveness: the outer Subgraph has the video output.
        expect(out2 !== undefined).toBe(true)
        expect(planOf(planTimelineDrop(two.wrapperId, "video", two.graph.nodes, two.graph.connections, out2)))
            .toBe(`vp/${two.wrapperId}/${out2}/2`)
    })

    test("a Subgraph's input feeds only the output it reaches", () => {
        // Inside: Proxy X > Clip Media "held" (an output), and Clip Media
        // "cin" (an input) > Clip Media "passed" (an output). On the board,
        // Proxy B feeds the input.
        const x = proxy("x", "gX")
        const held = clipMedia("held")
        const cin = clipMedia("cin", 0, 300)
        const passed = clipMedia("passed", 300, 300)
        const flat: Graph = {
            nodes: [x, held, cin, passed],
            connections: [
                wire(x, portOf(x, "out-video", true), held, portOf(held, "in-media", false)),
                wire(cin, portOf(cin, "out-media", true), passed, portOf(passed, "in-media", false)),
            ],
        }
        const g = group(flat, ["x", "held", "cin", "passed"])
        const w = nodeOf(g.graph, g.wrapperId)
        const inPort = w.inputs.find(p => p.type === "video" && p.id.endsWith("-in-cin"))?.id
        const heldOut = videoOut(g.graph, g.wrapperId, "held")
        const passedOut = videoOut(g.graph, g.wrapperId, "passed")
        // Liveness: one video input, two video outputs.
        expect(`${!!inPort}/${!!heldOut}/${!!passedOut}`).toBe("true/true/true")
        const b = proxy("b", "gB", -400, 0)
        const nodes = [...g.graph.nodes, b]
        const connections = [...g.graph.connections, wire(b, portOf(b, "out-video", true), w, inPort!)]

        // The held output reads Proxy X inside, not Proxy B at the door.
        expect(planOf(planTimelineDrop(g.wrapperId, "video", nodes, connections, heldOut))).toBe(`x/${g.wrapperId}/${heldOut}/2`)
        // The passed output reads Proxy B through the input: a board node,
        // wired as itself, as a Monitor's source is.
        expect(planOf(planTimelineDrop(g.wrapperId, "video", nodes, connections, passedOut))).toBe("b/-/-/2")
    })
})

// The board

type Action = {
    type: string; paramKey?: string; value?: unknown; connectionIds?: string[]
    connection?: { id: string; fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string; managed?: boolean }
}

/** An empty Timeline, 4 s long. */
function timeline(x: number): GraphNode {
    const vt = createGraphNode({ type: "videoTimeline", x, y: 60, id: "vt1", label: "Timeline" })
    vt.width = 520
    vt.params = { ...(vt.params as Record<string, unknown>), tracks: [{ clips: [] }, { clips: [] }], width: 64, height: 48, fps: 8 } as never
    return vt
}
const clipCount = () => { try { return getText("timeline-debug-clipcount-vt1") } catch { return "" } }
function lastTracks(actions: Action[]): Array<{ clips: Array<{ sourceGuid: string; duration: number }> }> {
    return (actions.filter(a => a.type === "paramChange" && a.paramKey === "tracks").pop()?.value ?? []) as never
}

describe("Subgraph video drop: on the board", () => {
    test("dropping the Subgraph's video output lands the Proxy's clip, wired from the Subgraph", async () => {
        magerie.setWindowSize(1400, 900)
        const g = groupedVideo()
        const w = nodeOf(g.graph, g.wrapperId)
        w.x = 40
        w.y = 60
        const board: Graph = { nodes: [...g.graph.nodes, timeline(560)], connections: g.graph.connections }
        const actions: Action[] = []
        mountTestHarness(<NodeGraphWithProviders initialGraph={board} onAction={(a) => actions.push(a as Action)} />)
        await settle("both nodes laid out", () => getRect("node-vt1").width > 0 && getRect(`node-${g.wrapperId}`).width > 0, { budgetMs: 3000 })
        expect(clipCount()).toBe("0")

        const vt = getRect("node-vt1")
        const p = { x: vt.x + TIMELINE_CHROME.gutterWidth + 40, y: vt.y + TIMELINE_CHROME.rulerHeight + TIMELINE_CHROME.laneHeight * 0.5 }
        expect(dragPortTo(g.wrapperId, g.out, p.x, p.y)).toBe(true)
        pointerSequence([{ type: "up", x: p.x, y: p.y }])

        await settle("clipCount() === '1'", () => clipCount() === "1", { budgetMs: 2000 })
        const clip = lastTracks(actions).flatMap(t => t.clips)[0]
        expect(`${clip?.sourceGuid}/${clip?.duration}`).toBe("gIn/2")
        const added = actions.filter(a => a.type === "addConnection").map(a => a.connection!)
        expect(added.map(c => `${c.fromNodeId}/${c.fromPortId}>${c.toNodeId}/${c.managed}`))
            .toEqual([`${g.wrapperId}/${g.out}>vt1/true`])
        // The tracks write ran the prune (its trigger), and it kept the wire:
        // the Subgraph's wire carries the clip's guid.
        await wallSleep(50)
        flushAll()
        const removed = actions.filter(a => a.type === "removeConnections").flatMap(a => a.connectionIds ?? [])
        expect(removed.includes(added[0].id)).toBe(false)
    })
})

// The Timeline's video

interface Api { engine: UsePipelineResult["engine"] }
function Harness({ graph, onReady }: { graph: Graph; onReady: (api: Api) => void }) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => toExecutableNodes(graph.nodes), [graph])
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        // Interiors run natively only through the child-graph shadow.
        installChildGraphSyncProvider()
        pipe.setGraph(nodes, graph.connections)
        onReady({ engine: pipe.engine })
    }, [])
    return null
}

/** The guids of the clips the Timeline's video carries, fed from `fromId`'s
 *  `fromPort` with one 2 s clip of `gIn`. */
async function timelineGuids(graph: Graph, fromId: string, fromPort: string): Promise<string> {
    const vt = timeline(560)
    vt.params = { ...(vt.params as Record<string, unknown>), tracks: [{ clips: [{ id: "c1", sourceGuid: "gIn", timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }] } as never
    const full: Graph = {
        nodes: [...graph.nodes, vt],
        connections: [...graph.connections, wire(nodeOf(graph, fromId), fromPort, vt, portOf(vt, "in-video-1", false))],
    }
    let api: Api | null = null
    mountTestHarness(<Harness graph={full} onReady={(a) => { api = a }} />)
    flushAll()
    await wallSleep(10)
    if (!api) throw new Error("harness")
    const engine = (api as Api).engine
    await engine.execute()
    const out = engine.getNodeOutput("vt1", "out-video")
    if (!out || out.type !== "video") return `no video (${out?.type})`
    return out.descriptor.tracks.flatMap(t => t.clips.map(c => c.sourceRef.guid)).join(",")
}

describe("Subgraph video drop: the Timeline's video", () => {
    test("control: fed by the flat Clip Media, the Timeline's video carries the clip", async () => {
        const g = flatVideo()
        expect(await timelineGuids(g, "cm", portOf(nodeOf(g, "cm"), "out-media", true))).toBe("gIn")
    })

    test("fed by the Subgraph's video output, it carries the clip too", async () => {
        const g = groupedVideo()
        expect(await timelineGuids(g.graph, g.wrapperId, g.out)).toBe("gIn")
    })
})
