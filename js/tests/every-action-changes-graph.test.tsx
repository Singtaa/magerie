// Every NodeGraphAction type, sent through useGraphActions (the App's action
// path), lands in the graph exactly as applyGraphAction says. The no-op filter
// in front of it (actionChangesGraph) is a hand-kept copy of what each action
// changes; a field it misses drops the edit with no error. An images-only
// moveSelection never reached the App's graph (#951).
//
// SAMPLES is keyed by every action type: a new type without an entry fails
// tsc. A string entry says why the type changes no graph data.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { applyGraphAction, createGraphNode, useGraphActions, type Graph, type NodeGraphAction } from "../src/node-graph"
import type { PenStroke, VectorAnchor, VectorPath } from "../src/graph-model"
import { ellipseAnchors, FULL_ELLIPSE_ARC } from "../src/vector"

type ActionType = NodeGraphAction["type"]
type Samples = { [K in ActionType]: Array<Extract<NodeGraphAction, { type: K }>> | string }

const anchor = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const square = (x: number, y: number) => [anchor(x, y), anchor(x + 20, y), anchor(x + 20, y + 20), anchor(x, y + 20)]
const pathStyle = { fill: "#336699", stroke: "#000000", strokeWidth: 2 }
const path = (id: string, frameId?: string): VectorPath => ({ id, anchors: square(120, 120), closed: true, style: pathStyle, ...(frameId ? { frameId } : {}) })
const stroke = (id: string): PenStroke => ({ id, points: [{ x: 10, y: 10 }, { x: 40, y: 30 }], color: "#ff0000", size: 4 })

function fixture(): Graph {
    return {
        nodes: [
            createGraphNode({ type: "image", id: "img1", x: 0, y: 0, width: 200, height: 200 }),
            createGraphNode({ type: "blur", id: "blur1", x: 300, y: 0 }),
            createGraphNode({ type: "flipbook", id: "fb1", x: 600, y: 0 }),
            createGraphNode({ type: "vectorFrame", id: "frame1", x: 100, y: 100, width: 400, height: 300 }),
        ],
        connections: [{ id: "c1", fromNodeId: "img1", fromPortId: "out", toNodeId: "blur1", toPortId: "in" }],
        annotations: {
            strokes: [stroke("s1")],
            paths: [
                path("p1", "frame1"), path("p2", "frame1"), path("p3"),
                { id: "e1", anchors: ellipseAnchors(300, 250, 40, 40), closed: true, style: pathStyle, frameId: "frame1", arc: { ...FULL_ELLIPSE_ARC } },
            ],
            groups: [{ id: "g1", frameId: "frame1", order: 0, masks: [{ id: "m1", anchors: square(150, 150), closed: true, mode: "add" }] }],
            images: [{ id: "im1", frameId: "frame1", x: 140, y: 140, width: 50, height: 50, source: { kind: "asset", assetRef: "a1" } }],
            texts: [{ id: "t1", frameId: "frame1", x: 160, y: 160, text: "hi", fontFamily: "Inter", fontSize: 14, color: "#000000" }],
        },
    }
}

const newNode = () => createGraphNode({ type: "blur", id: "n-new", x: 900, y: 0 })
const conn = (id: string) => ({ id, fromNodeId: "blur1", fromPortId: "out", toNodeId: "img1", toPortId: "in" })
const move = { nodeIds: [] as string[], strokeIds: [] as string[], dx: 15, dy: 5, interim: false }
const style = (patch: Record<string, unknown>) => ({ type: "setTextObjectStyle" as const, textId: "t1", style: patch })

const SAMPLES: Samples = {
    addNode: [{ type: "addNode", node: newNode() }],
    addNodes: [
        { type: "addNodes", nodes: [newNode()] },
        { type: "addNodes", nodes: [], paths: [path("p-new", "frame1")] },
        { type: "addNodes", nodes: [], groups: [{ id: "g-new", frameId: "frame1", order: 1 }] },
    ],
    extractFlipbookFrame: [{ type: "extractFlipbookFrame", node: newNode(), flipbookNodeId: "fb1", frames: [{ id: "f1", hold: 1 }], activeFrame: 0 }],
    importFlipbookFrames: [{ type: "importFlipbookFrames", nodeId: "fb1", frames: [{ id: "f1", hold: 2 }], width: 64, height: 48, importedSourceRevision: 3 }],
    removeNodes: [{ type: "removeNodes", nodeIds: ["blur1"] }, { type: "removeNodes", nodeIds: ["frame1"] }],
    moveNodes: [{ type: "moveNodes", nodeIds: ["img1"], dx: 10, dy: 0, interim: false }],
    arrangeNodes: [{ type: "arrangeNodes", moves: [{ nodeId: "img1", dx: 10, dy: 0 }, { nodeId: "frame1", dx: 0, dy: 5 }] }],
    resizeNode: [
        { type: "resizeNode", nodeId: "img1", width: 260, height: 200, interim: false },
        { type: "resizeNode", nodeId: "img1", width: 200, height: 200, x: 5, interim: false },
        { type: "resizeNode", nodeId: "img1", width: 200, height: 200, y: 5, interim: false },
    ],
    resizeNodes: [
        { type: "resizeNodes", resizes: [{ nodeId: "img1", width: 260, height: 240 }] },
        { type: "resizeNodes", resizes: [{ nodeId: "img1", width: 200, height: 200, x: 7 }] },
        { type: "resizeNodes", resizes: [], scales: [{ nodeId: "frame1", scale: 2 }] },
    ],
    rotateNode: [{ type: "rotateNode", nodeId: "img1", rotation: 45, interim: false }],
    paramChange: [{ type: "paramChange", nodeId: "blur1", paramKey: "radius", value: 12345, interim: false }],
    layerOp: [{ type: "layerOp", nodeId: "img1", layers: [], activeLayerId: "l9" }],
    flipbookOp: [{ type: "flipbookOp", nodeId: "fb1", frames: [{ id: "f2", hold: 1 }], activeFrame: 0 }],
    addConnection: [{ type: "addConnection", connection: conn("c2") }],
    removeConnections: [{ type: "removeConnections", connectionIds: ["c1"] }],
    replaceConnection: [{ type: "replaceConnection", removeConnectionId: "c1", connection: conn("c3") }],
    addNodeWithConnection: [{ type: "addNodeWithConnection", node: newNode(), connection: conn("c4") }],
    reorderNodes: [{ type: "reorderNodes", nodeIds: ["img1"], direction: "front" }, { type: "reorderNodes", nodeIds: ["frame1"], direction: "back" }],
    selectNodes: "selection only",
    selectConnections: "selection only",
    clearSelection: "selection only",
    paintStroke: "pixels live in native; the App acts on it, the graph is unchanged",
    clonePaintedTextures: "native texture copies only",
    clipboardCopy: "the clipboard only",
    nodeButtonPress: "a node button: the App acts on it, the graph is unchanged",
    setNodeHidden: [{ type: "setNodeHidden", nodeIds: ["blur1"], hidden: true }],
    setNodeExported: [{ type: "setNodeExported", nodeIds: ["blur1"], exported: true }],
    setNodeMinimal: [{ type: "setNodeMinimal", nodeIds: ["blur1"], minimal: true }],
    renameNode: [{ type: "renameNode", nodeId: "blur1", label: "Renamed" }],
    renameSubgraphPort: "needs a subgraph fixture; the filter's default passes it (subgraph-port-rename tests cover it)",
    makeClipSignalGraphUnique: "needs a timeline + subgraph fixture; the filter's default passes it",
    addStroke: [{ type: "addStroke", stroke: stroke("s2") }],
    removeStroke: [{ type: "removeStroke", strokeId: "s1" }],
    removeStrokes: [{ type: "removeStrokes", strokeIds: ["s1"] }],
    moveStrokes: [{ type: "moveStrokes", strokeIds: ["s1"], dx: 0, dy: 8, interim: false }],
    clearStrokes: [{ type: "clearStrokes" }],
    addVectorPath: [{ type: "addVectorPath", path: path("p-new", "frame1") }],
    updateVectorPath: [
        { type: "updateVectorPath", pathId: "p1", anchors: square(130, 130) },
        { type: "updateVectorPath", pathId: "p1", anchors: square(120, 120), setFrameId: null },
    ],
    removeVectorPath: [{ type: "removeVectorPath", pathId: "p1" }],
    removeVectorPaths: [{ type: "removeVectorPaths", pathIds: ["p1", "p2"] }],
    addFrameImage: [{ type: "addFrameImage", element: { id: "im2", frameId: "frame1", x: 200, y: 200, width: 40, height: 40, source: { kind: "node", nodeId: "img1" } } }],
    updateFrameImage: [
        { type: "updateFrameImage", elementId: "im1", x: 150, y: 140, width: 50, height: 50 },
        { type: "updateFrameImage", elementId: "im1", x: 140, y: 140, width: 50, height: 50, rotation: 30 },
    ],
    removeFrameImage: [{ type: "removeFrameImage", elementId: "im1" }],
    setVectorPathStyle: [{ type: "setVectorPathStyle", pathId: "p1", style: { ...pathStyle, fill: "#ff0000" } }],
    setVectorPathStyles: [{ type: "setVectorPathStyles", pathIds: ["p1", "p2"], patch: { strokeWidth: 9 } }],
    setVectorMemberBlend: [
        { type: "setVectorMemberBlend", memberIds: ["p1"], blendMode: "multiply" },
        { type: "setVectorMemberBlend", memberIds: ["im1"], blendMode: "screen" },
        { type: "setVectorMemberBlend", memberIds: ["t1"], blendMode: "overlay" },
    ],
    setVectorPathFrame: [{ type: "setVectorPathFrame", pathId: "p3", frameId: "frame1" }, { type: "setVectorPathFrame", pathId: "p1", frameId: null }],
    setVectorFrameSize: [{ type: "setVectorFrameSize", nodeId: "frame1", width: 333, height: 222 }],
    scaleVectorFrame: [{ type: "scaleVectorFrame", nodeId: "frame1", scale: 2 }, { type: "scaleVectorFrame", nodeId: "frame1", scale: 0.5, anchor: "center" }],
    setVectorFrameOutputSize: [{ type: "setVectorFrameOutputSize", nodeId: "frame1", outputWidth: 640, outputHeight: 480 }],
    reparentVectorItem: [
        { type: "reparentVectorItem", kind: "path", id: "p1", parentId: "g1", frameId: "frame1", order: 0 },
        { type: "reparentVectorItem", kind: "image", id: "im1", parentId: "g1", frameId: "frame1", order: 0 },
        { type: "reparentVectorItem", kind: "text", id: "t1", parentId: "g1", frameId: "frame1", order: 0 },
    ],
    createVectorGroup: [{ type: "createVectorGroup", group: { id: "g2", frameId: "frame1", order: 1 }, childPathIds: ["p1"], childGroupIds: [] }],
    ungroupVectorGroup: [{ type: "ungroupVectorGroup", groupId: "g1" }],
    setVectorGroupProps: [
        { type: "setVectorGroupProps", groupId: "g1", name: "Renamed" },
        { type: "setVectorGroupProps", groupId: "g1", visible: false },
        { type: "setVectorGroupProps", groupId: "g1", locked: true },
        { type: "setVectorGroupProps", groupId: "g1", collapsed: true },
    ],
    setVectorMasks: [{ type: "setVectorMasks", groupId: "g1", masks: [] }],
    convertPathToMask: [{ type: "convertPathToMask", pathId: "p2", groupId: "g1", maskId: "m2", mode: "subtract" }],
    releaseMaskToPath: [{ type: "releaseMaskToPath", groupId: "g1", maskId: "m1", pathId: "p-released" }],
    addTextObject: [{ type: "addTextObject", text: { id: "t2", x: 0, y: 0, text: "new", fontFamily: "Inter", fontSize: 12, color: "#000000" } }],
    updateTextObject: [
        { type: "updateTextObject", textId: "t1", x: 170 },
        { type: "updateTextObject", textId: "t1", y: 170 },
        { type: "updateTextObject", textId: "t1", text: "changed" },
        { type: "updateTextObject", textId: "t1", maxWidth: 80 },
        { type: "updateTextObject", textId: "t1", boxHeight: 40 },
        { type: "updateTextObject", textId: "t1", rotation: 15 },
        { type: "updateTextObject", textId: "t1", fontSize: 30 },
        { type: "updateTextObject", textId: "t1", setFrameId: null },
    ],
    setTextObjectStyle: [
        style({ fontFamily: "Menlo" }), style({ fontSize: 22 }), style({ color: "#00ff00" }), style({ fontWeight: 700 }),
        style({ italic: true }), style({ align: "center" }), style({ maxWidth: 90 }),
    ],
    removeTextObject: [{ type: "removeTextObject", textId: "t1" }],
    removeTextObjects: [{ type: "removeTextObjects", textIds: ["t1"] }],
    reorderVectorItems: [{ type: "reorderVectorItems", items: [{ kind: "path", id: "p1", order: 5 }] }],
    hideLockVectorItems: [
        { type: "hideLockVectorItems", items: [{ kind: "path", id: "p1" }], visible: false },
        { type: "hideLockVectorItems", items: [{ kind: "image", id: "im1" }], locked: true },
        { type: "hideLockVectorItems", items: [{ kind: "text", id: "t1" }], visible: false },
        { type: "hideLockVectorItems", items: [{ kind: "group", id: "g1" }], locked: true },
    ],
    transformFrameMembers: [
        { type: "transformFrameMembers", items: [{ kind: "path", id: "p1" }], m: [1, 0, 0, 1, 10, 5] },
        { type: "transformFrameMembers", items: [{ kind: "image", id: "im1" }], m: [2, 0, 0, 2, 0, 0] },
    ],
    setVectorMemberSizes: [
        { type: "setVectorMemberSizes", writes: [{ kind: "path", id: "p1", anchors: square(100, 100) }] },
        { type: "setVectorMemberSizes", writes: [{ kind: "image", id: "im1", x: 140, y: 140, width: 80, height: 60 }] },
        { type: "setVectorMemberSizes", writes: [{ kind: "text", id: "t1", x: 160, y: 160, maxWidth: 70, boxHeight: 30 }] },
    ],
    setVectorMemberOpacity: [{ type: "setVectorMemberOpacity", opacities: { p1: 0.5, im1: 0.25, t1: 0.75 } }],
    setVectorMemberName: [{ type: "setVectorMemberName", memberId: "p1", name: "Named" }],
    setVectorPathArc: [{ type: "setVectorPathArc", pathId: "e1", arc: { start: 0, sweep: 0.5, ratio: 0 } }],
    moveVectorItemsToFrames: [{ type: "moveVectorItemsToFrames", items: [{ kind: "path", id: "p3", frameId: "frame1" }] }],
    removeVectorGroup: [{ type: "removeVectorGroup", groupId: "g1" }],
    removeFrameMembers: [{ type: "removeFrameMembers", ids: ["p1"] }, { type: "removeFrameMembers", ids: ["im1", "t1"] }],
    pasteFrameMembers: [{
        type: "pasteFrameMembers", newIds: { p1: "p1-paste" }, frameId: "frame1",
        clip: { ids: ["p1"], frames: [], paths: [path("p1", "frame1")], groups: [], images: [], texts: [] },
    }],
    duplicateFrameMembers: [{ type: "duplicateFrameMembers", ids: ["p1"], newIds: { p1: "p1-dup" }, place: "above" }],
    // One sample per id list: each alone must reach the graph.
    moveSelection: [
        { type: "moveSelection", ...move, nodeIds: ["img1"], strokeIds: ["s1"] },
        { type: "moveSelection", ...move, nodeIds: ["img1"] },
        { type: "moveSelection", ...move, strokeIds: ["s1"] },
        { type: "moveSelection", ...move, pathIds: ["p1"] },
        { type: "moveSelection", ...move, textIds: ["t1"] },
        { type: "moveSelection", ...move, imageIds: ["im1"] },
        { type: "moveSelection", ...move, groupIds: ["g1"] },
    ],
    setGraph: [{ type: "setGraph", graph: { nodes: [], connections: [] } }],
}

function mountActions(graph: Graph) {
    let api: ReturnType<typeof useGraphActions> | null = null
    function Owner() {
        api = useGraphActions(graph)
        return <View testID="actions-owner" />
    }
    mountTestHarness(<Owner />)
    flushAll()
    return () => api!
}

const label = (a: NodeGraphAction) => JSON.stringify(a, (k, v) => (k === "type" || k === "node" || k === "interim" ? undefined : v)).slice(0, 90)

describe("Every action type reaches the graph (#951)", () => {
    for (const type of Object.keys(SAMPLES) as ActionType[]) {
        const samples = SAMPLES[type]
        if (typeof samples === "string") continue
        test(type, () => {
            try {
                for (const action of samples) {
                    const actions = mountActions(fixture())
                    const before = actions().getGraph()
                    const expected = applyGraphAction(before, action)
                    // The sample is a real change, or it proves nothing.
                    expect({ sample: label(action), changes: JSON.stringify(expected) !== JSON.stringify(before) }).toEqual({ sample: label(action), changes: true })
                    actions().handleAction(action)
                    flushAll()
                    expect({ sample: label(action), graph: actions().getGraph() }).toEqual({ sample: label(action), graph: expected })
                }
            } finally {
                mountTestHarness(<View />)
            }
        })
    }
})
