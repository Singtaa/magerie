// #1060: a wire dropped on a taken input replaces the
// wire there, and whether it may go in is judged with the old wire out, so
// a filter's image input fed a still takes a video in its place. Undo puts
// the old wire back in one step. A video into a filter whose wire below goes
// to a node that can't take video goes in, unplugs that wire and names it
// ("Disconnected Levels > Image"), all one undo step. A wire
// dropped where it can't go itself makes nothing, never the wire's default
// node on top of the target, and says why at the drop (usability
// item 3); a Timeline's picture into a filter is refused at the wire (item 5).
// An agent's wire that would break one below is still refused. On the app's board
// (GraphContentArea), so the native graph shadow judges the drop as it does
// for a person.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, getElement, findText, expectElement, beforeEach, afterEach } from "./framework"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { connectPorts, dragPortTo, releaseDrag, cancelDrag, getPortCenter, getNodeGraphDebugState } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import type { Connection } from "../src/graph-model"
import { applyActionsToInterior } from "../src/mcp/graphVerbs"
import { COMPOSITE_INTO_FILTER } from "../src/video"

const wire = (id: string, from: string, fromPort: string, to: string, toPort: string): Connection =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

interface Board {
    graph: Graph
    log: NodeGraphAction[]
    applied: React.MutableRefObject<Graph | null>
    undo: React.MutableRefObject<(() => void) | null>
    redo: React.MutableRefObject<(() => void) | null>
}

/** Noise > Levels, and beside them a Video Proxy, a Flipbook and a second
 *  still; `below` is wired from Levels' output, `extra` stands alone. */
function mount(below: { type: string; port: string } | null = null, extra: GraphNode[] = []): Board {
    const nodes = [
        createGraphNode({ type: "noise", id: "noise", x: 40, y: 60, params: { width: 64, height: 64 } }),
        createGraphNode({ type: "videoProxy", id: "proxy", x: 40, y: 440 }),
        createGraphNode({ type: "noise", id: "still", x: 1000, y: 60, params: { width: 64, height: 64 } }),
        createGraphNode({ type: "flipbook", id: "flip", x: 960, y: 400 }),
        createGraphNode({ type: "levels", id: "levels", x: 380, y: 60 }),
    ]
    const connections = [wire("c1", "noise", "out-image", "levels", "in-image")]
    if (below) {
        nodes.push(createGraphNode({ type: below.type, id: "below", x: 720, y: 60 }))
        connections.push(wire("c2", "levels", "out-image", "below", below.port))
    }
    nodes.push(...extra)
    const graph: Graph = { nodes, connections, annotations: { strokes: [], paths: [], texts: [] } }
    const b: Board = { graph, log: [], applied: { current: null }, undo: { current: null }, redo: { current: null } }
    mountTestHarness(
        <GraphContentAreaBoard graph={graph} activeTool="pointer" onAction={(a) => b.log.push(a)} appliedRef={b.applied} undoRef={b.undo} redoRef={b.redo} />,
    )
    advanceFrames(2)
    return b
}

/** Who feeds Levels' image input in the board's graph now. */
function levelsFeed(b: Board): string {
    const into = (b.applied.current ?? b.graph).connections.filter(c => c.toNodeId === "levels" && c.toPortId === "levels-in-image")
    return into.map(c => c.fromNodeId).join(",")
}

function replaced(b: Board, from: string): boolean {
    return b.log.some(a => a.type === "replaceConnection" && a.removeConnectionId === "c1" && a.connection.fromNodeId === from)
}

/** Mid-drag from `nodeId`'s port, over Levels' image input: is it
 *  offered? The drag is cancelled, so nothing is wired. */
function offeredWhileDragging(b: Board, nodeId: string, portId: string): boolean {
    const target = getPortCenter("levels", "levels-in-image")!
    expect(dragPortTo(nodeId, portId, target.x, target.y)).toBe(true)
    const state = getNodeGraphDebugState()
    expect(state.dragType, "a wire drag").toBe("connection")
    const offered = state.validDropTargets.some(t => t.nodeId === "levels" && t.portId === "levels-in-image")
    const before = b.log.length
    cancelDrag()
    expect(b.log.slice(before).map(a => a.type).join(","), "the probe wires nothing").toBe("")
    return offered
}

function step(ref: React.MutableRefObject<(() => void) | null>): void {
    ref.current!()
    flushAll()
}

describe("a wire dropped on a taken input replaces it (#1060)", () => {
    beforeEach(releaseBoard)
    afterEach(releaseBoard)

    test("a Video Proxy's video onto Levels fed a still: offered, and it replaces the still", () => {
        const b = mount()
        expect(offeredWhileDragging(b, "proxy", "proxy-out-video"), "Levels' taken input offered to the video").toBe(true)
        expect(connectPorts("proxy", "proxy-out-video", "levels", "levels-in-image")).toBe(true)
        expect(replaced(b, "proxy"), "replaceConnection on c1").toBe(true)
        expect(levelsFeed(b)).toBe("proxy")
    })

    test("a Flipbook's video onto Levels fed a still replaces it", () => {
        const b = mount()
        expect(connectPorts("flip", "flip-out-video", "levels", "levels-in-image")).toBe(true)
        expect(replaced(b, "flip"), "replaceConnection on c1").toBe(true)
        expect(levelsFeed(b)).toBe("flip")
    })

    test("dropped on Levels' body, not its port, it replaces too", () => {
        const b = mount()
        const body = getElement("node-levels").getScreenRect()
        expect(body.width > 0, "Levels' body on screen").toBe(true)
        expect(dragPortTo("proxy", "proxy-out-video", body.x + body.width / 2, body.y + body.height / 2)).toBe(true)
        releaseDrag(body.x + body.width / 2, body.y + body.height / 2)
        expect(replaced(b, "proxy"), "replaceConnection on c1").toBe(true)
        expect(levelsFeed(b)).toBe("proxy")
    })

    test("dragged from the taken input to the video, it replaces too", () => {
        const b = mount()
        expect(connectPorts("levels", "levels-in-image", "proxy", "proxy-out-video")).toBe(true)
        expect(replaced(b, "proxy"), "replaceConnection on c1").toBe(true)
        expect(levelsFeed(b)).toBe("proxy")
    })

    test("with a Blur below, the video replaces the still and both carry it on", () => {
        const b = mount({ type: "blur", port: "in-image" })
        expect(connectPorts("proxy", "proxy-out-video", "levels", "levels-in-image")).toBe(true)
        expect(replaced(b, "proxy"), "replaceConnection on c1").toBe(true)
        expect(levelsFeed(b)).toBe("proxy")
        expect((b.applied.current?.connections ?? []).some(c => c.id === "c2"), "Levels > Blur kept").toBe(true)
    })

    test("Cmd+Z puts the still back in one step, Shift+Cmd+Z the video", () => {
        const b = mount()
        expect(connectPorts("proxy", "proxy-out-video", "levels", "levels-in-image")).toBe(true)
        const replace = b.log.find((x): x is Extract<NodeGraphAction, { type: "replaceConnection" }> => x.type === "replaceConnection")
        expect(!!replace, "replaced").toBe(true)
        // What the board draws: an undo restores the graph without an
        // applied action, so the applied graph would not show it.
        const drawn = () => `c1:${!!magerie.findElementByTestId("connection-c1")} video:${!!magerie.findElementByTestId(`connection-${replace!.connection.id}`)}`
        expect(drawn(), "after the drop").toBe("c1:false video:true")
        step(b.undo)
        expect(drawn(), "one undo").toBe("c1:true video:false")
        step(b.redo)
        expect(drawn(), "redo").toBe("c1:false video:true")
    })

    test("into Levels that feeds Image to Video, the video is offered, goes in and unplugs the wire below", () => {
        const b = mount({ type: "videoRender", port: "in-image" })
        expect(offeredWhileDragging(b, "proxy", "proxy-out-video"), "video offered with c1 in").toBe(true)
        expect(connectPorts("proxy", "proxy-out-video", "levels", "levels-in-image")).toBe(true)
        expect(levelsFeed(b)).toBe("proxy")
        expect(wired(b, "c2"), "Levels > Image to Video unplugged").toBe(false)
        expect(notice()).toBe(`Disconnected Levels > ${labelOf(b, "below")}`)
    })
})

/** What the board was asked to make since `before`. */
const madeSince = (b: Board, before: number): string => b.log.slice(before).map(a => a.type).join(",")

/** The notice a drop shows (why it made nothing, or what it unplugged), or null. */
const notice = (): string | null => findText("drop-refusal-notice-text")

/** Whether the board's graph now holds wire `id`. */
const wired = (b: Board, id: string): boolean => (b.applied.current ?? b.graph).connections.some(c => c.id === id)

/** A node's name as the board shows it. */
const labelOf = (b: Board, id: string): string => {
    const n = b.graph.nodes.find(x => x.id === id)!
    return n.label || n.type
}

/** Releases a drag from `nodeId`'s port at (x, y) and returns what the
 *  board was asked to make. */
function dropAt(b: Board, nodeId: string, portId: string, x: number, y: number): string {
    const before = b.log.length
    expect(dragPortTo(nodeId, portId, x, y), `a drag from ${portId}`).toBe(true)
    expect(getNodeGraphDebugState().dragType, "a wire drag").toBe("connection")
    releaseDrag(x, y)
    return madeSince(b, before)
}

function portAt(nodeId: string, portId: string): { x: number; y: number } {
    const at = getPortCenter(nodeId, portId)
    expect(!!at, `port-${nodeId}-${portId} on screen`).toBe(true)
    return at!
}

function bodyCentre(nodeId: string): { x: number; y: number } {
    const r = getElement(`node-${nodeId}`).getScreenRect()
    expect(r.width > 0 && r.height > 0, `node-${nodeId} on screen`).toBe(true)
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

describe("a wire dropped where it can't go makes nothing and says why (#1060)", () => {
    beforeEach(releaseBoard)
    afterEach(releaseBoard)

    test("the gate: dropped on empty board, a video wire still makes its Monitor", () => {
        const b = mount()
        expect(dropAt(b, "proxy", "proxy-out-video", 700, 760)).toBe("addNodeWithConnection")
        expect(notice(), "no notice on an empty-board drop").toBe(null)
    })

    test("a video onto Levels that feeds a paint Image goes in, unplugs Levels > Image and says so", () => {
        const b = mount({ type: "image", port: "in-image" })
        expect(offeredWhileDragging(b, "proxy", "proxy-out-video"), "offered while dragging").toBe(true)
        const at = portAt("levels", "levels-in-image")
        expect(dropAt(b, "proxy", "proxy-out-video", at.x, at.y), "the wire below out, the video in").toBe("removeConnections,replaceConnection")
        expect(levelsFeed(b)).toBe("proxy")
        expect(wired(b, "c2"), "Levels > Image unplugged").toBe(false)
        expect(notice()).toBe("Disconnected Levels > Image")
        expectElement("drop-refusal-notice").toBeVisible()
        expectElement("drop-refusal-notice").toBeInsideOf("node-graph")
        expectElement("drop-refusal-notice-text").toMeetWCAG("AA")
        expectElement("drop-refusal-notice-text").toNotBeTruncated()
    })

    test("on Levels' body, not its port, the same", () => {
        const b = mount({ type: "image", port: "in-image" })
        const at = bodyCentre("levels")
        expect(dropAt(b, "proxy", "proxy-out-video", at.x, at.y), "the wire below out, the video in").toBe("removeConnections,replaceConnection")
        expect(wired(b, "c2"), "Levels > Image unplugged").toBe(false)
        expect(notice()).toBe("Disconnected Levels > Image")
    })

    test("one Cmd+Z puts back the still and the wire below; Shift+Cmd+Z unplugs again", () => {
        const b = mount({ type: "image", port: "in-image" })
        const at = portAt("levels", "levels-in-image")
        expect(dropAt(b, "proxy", "proxy-out-video", at.x, at.y)).toBe("removeConnections,replaceConnection")
        const video = b.log.find((x): x is Extract<NodeGraphAction, { type: "replaceConnection" }> => x.type === "replaceConnection")!.connection.id
        // What the board draws: an undo restores the graph without an
        // applied action, so the applied graph would not show it.
        const drawn = () => ["c1", "c2", video].map(id => `${id === video ? "video" : id}:${!!magerie.findElementByTestId(`connection-${id}`)}`).join(" ")
        expect(drawn(), "after the drop").toBe("c1:false c2:false video:true")
        step(b.undo)
        expect(drawn(), "one undo").toBe("c1:true c2:true video:false")
        step(b.redo)
        expect(drawn(), "redo").toBe("c1:false c2:false video:true")
    })

    test("an agent's wire that would break the one below is still refused, with the reason", () => {
        const graph: Graph = {
            nodes: [
                createGraphNode({ type: "videoProxy", id: "proxy", x: 40, y: 440 }),
                createGraphNode({ type: "levels", id: "levels", x: 380, y: 60 }),
                createGraphNode({ type: "image", id: "below", x: 720, y: 60 }),
            ],
            connections: [wire("c2", "levels", "out-image", "below", "in-image")],
        }
        const r = applyActionsToInterior(graph, [{ action: "addConnection", fromNode: "proxy", fromPort: "out-video", toNode: "levels", toPort: "in-image" }])
        expect(r.rows[0].error ?? "").toContain("Levels feeds Image, which can't take a video")
    })

    test("a video onto a paint Image's input makes nothing: Image can't take a video", () => {
        const b = mount({ type: "image", port: "in-image" })
        const at = portAt("below", "below-in-image")
        expect(dropAt(b, "proxy", "proxy-out-video", at.x, at.y), "nothing made").toBe("")
        expect(notice()).toBe("Image can't take a video")
    })

    test("an Effect onto Levels makes nothing and says why, on its port or its body; onto a Scene's Object it wires", () => {
        const b = mount(null, [
            createGraphNode({ type: "effect", id: "fx", x: 40, y: 260 }),
            createGraphNode({ type: "scene", id: "stage", x: 700, y: 400 }),
        ])
        const at = portAt("levels", "levels-in-image")
        expect(dropAt(b, "fx", "fx-out-effect", at.x, at.y), "nothing made").toBe("")
        expect(levelsFeed(b)).toBe("noise")
        expect(notice()).toBe("Levels can't take an effect")
        const body = bodyCentre("levels")
        expect(dropAt(b, "fx", "fx-out-effect", body.x, body.y), "nothing made").toBe("")
        expect(notice()).toBe("Levels can't take an effect")
        const object = portAt("stage", "stage-in-object-1")
        expect(dropAt(b, "fx", "fx-out-effect", object.x, object.y), "the effect into the Scene").toBe("addConnection")
    })

    test("a Flipbook's Frames onto Levels makes nothing: Levels can't take frames", () => {
        const b = mount()
        const at = portAt("levels", "levels-in-image")
        expect(dropAt(b, "flip", "flip-out-frames", at.x, at.y), "nothing made").toBe("")
        expect(levelsFeed(b)).toBe("noise")
        expect(notice()).toBe("Levels can't take frames")
    })

    test("the next wire drag clears the notice", () => {
        const b = mount()
        const at = portAt("levels", "levels-in-image")
        expect(dropAt(b, "flip", "flip-out-frames", at.x, at.y)).toBe("")
        expect(notice() !== null, "the notice up").toBe(true)
        expect(dragPortTo("still", "still-out-image", 700, 760)).toBe(true)
        expect(notice(), "gone once the next drag starts").toBe(null)
        cancelDrag()
    })
})

describe("a Timeline's picture into a filter is refused at the wire (#1060)", () => {
    beforeEach(releaseBoard)
    afterEach(releaseBoard)

    const timeline = () => createGraphNode({ type: "videoTimeline", id: "tl", x: 380, y: 480 })

    test("not offered while dragging; dropped on Levels it makes nothing and says why", () => {
        const b = mount(null, [timeline()])
        expect(offeredWhileDragging(b, "proxy", "proxy-out-video"), "the gate: a Proxy's video offered").toBe(true)
        expect(offeredWhileDragging(b, "tl", "tl-out-video"), "the Timeline's picture refused").toBe(false)
        const at = portAt("levels", "levels-in-image")
        expect(dropAt(b, "tl", "tl-out-video", at.x, at.y), "nothing made").toBe("")
        expect(levelsFeed(b)).toBe("noise")
        expect(notice()).toBe(COMPOSITE_INTO_FILTER)
    })

    test("an agent's wire is refused with the same sentence; a Proxy's goes in", () => {
        const graph: Graph = {
            nodes: [timeline(), createGraphNode({ type: "videoProxy", id: "proxy", x: 40, y: 440 }), createGraphNode({ type: "levels", id: "levels", x: 380, y: 60 })],
            connections: [],
        }
        const refused = applyActionsToInterior(graph, [{ action: "addConnection", fromNode: "tl", fromPort: "out-video", toNode: "levels", toPort: "in-image" }])
        expect(refused.rows[0].error ?? "").toContain(COMPOSITE_INTO_FILTER)
        const taken = applyActionsToInterior(graph, [{ action: "addConnection", fromNode: "proxy", fromPort: "out-video", toNode: "levels", toPort: "in-image" }])
        expect(taken.rows[0].error ?? "", "the gate: a Proxy's video goes in").toBe("")
    })

    test("through a Monitor that feeds Levels, refused too", () => {
        const graph: Graph = {
            nodes: [
                timeline(),
                createGraphNode({ type: "videoMonitor", id: "mon", x: 40, y: 440 }),
                createGraphNode({ type: "levels", id: "levels", x: 380, y: 60 }),
            ],
            connections: [wire("c1", "mon", "out-video", "levels", "in-image")],
        }
        const r = applyActionsToInterior(graph, [{ action: "addConnection", fromNode: "tl", fromPort: "out-video", toNode: "mon", toPort: "in-video" }])
        expect(r.rows[0].error ?? "").toContain(COMPOSITE_INTO_FILTER)
    })
})
