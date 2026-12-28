// Every Frame member action reaches the Frame's raster: the production
// pipeline sync (useGraphPipelineSync, the real hook) re-sends the Frame's
// `_members` after each one, so what flows downstream and exports draws what
// the board shows. A member action missing from the sync's switch restacks or
// hides the board's art while the Frame's output keeps the old drawing until
// an unrelated action happens to re-sync it.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { View } from "magerie-react"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import type { UseGraphPipelineSyncResult } from "../src/app"
import { applyGraphAction, clipMembers } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import type { GraphNode, VectorPath } from "../src/graph-model"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import type { DocumentHandle } from "../src/document"
import type { FrameKeyframes } from "../src/node-types"

interface Api { sync: UseGraphPipelineSyncResult; graphRef: { current: Graph } }

function Harness({ initialGraph, onReady, onParams }: { initialGraph: Graph; onReady: (api: Api) => void; onParams: (nodeId: string, keys: string[]) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const graphRef = useRef<Graph>(initialGraph)
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({
        graphRef, pipe, dispatchGraphActionRef, docHandleRef,
        updateNodeParams: ((nodeId: string, params: Record<string, unknown>) => {
            onParams(nodeId, Object.keys(params))
            pipe.updateNodeParams(nodeId as never, params as never)
        }) as UsePipelineResult["updateNodeParams"],
    }))
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        sync.setPipelineGraph(toExecutableNodes(initialGraph.nodes), initialGraph.connections)
        onReady({ sync, graphRef })
    })
    return <View testID="sync-harness" style={{ width: 4, height: 4 }} />
}

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const square = (id: string, x: number, order: number): VectorPath =>
    ({ id, anchors: [A(x, 120), A(x + 40, 120), A(x + 40, 160), A(x, 160)], closed: true, style: RED, frameId: "vf1", parentId: "g1", order })
const frameNode: GraphNode = {
    id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 300, height: 200, label: "Frame",
    inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }], params: { width: 300, height: 200 },
}

/** Mount, then count the Frame's sends of `key` (its `_members` by default)
 *  that one action makes. */
function sendsFor(action: NodeGraphAction, prepare: (g: Graph) => Graph = g => g, key = "_members"): number {
    const graph: Graph = prepare({
        nodes: [frameNode], connections: [],
        annotations: { strokes: [], paths: [square("a", 120, 0), square("b", 140, 1)], groups: [{ id: "g1", frameId: "vf1", order: 0, name: "G" }] },
    })
    let api: Api | undefined
    let sends = 0
    mountTestHarness(<Harness initialGraph={graph} onReady={a => { api = a }} onParams={(id, keys) => { if (id === "vf1" && keys.includes(key)) sends++ }} />)
    flushAll()
    if (!api) throw new Error("harness")
    sends = 0
    api.graphRef.current = applyGraphAction(api.graphRef.current, action)
    api.sync.handleAction(action)
    flushAll()
    return sends
}

describe("Frame member actions reach the Frame's raster", () => {
    beforeEach(() => { _resetRootGraphHandleForTests() })

    test("a group's props (the listed control)", () => {
        expect(sendsFor({ type: "setVectorGroupProps", groupId: "g1", visible: false })).toBe(1)
    })
    test("reorderVectorItems (the order keys)", () => {
        expect(sendsFor({ type: "reorderVectorItems", items: [{ kind: "path", id: "a", order: 1 }, { kind: "path", id: "b", order: 0 }] })).toBe(1)
    })
    test("setVectorMemberBlend", () => {
        expect(sendsFor({ type: "setVectorMemberBlend", memberIds: ["a"], blendMode: "multiply" })).toBe(1)
    })
    test("setVectorMemberOpacity", () => {
        expect(sendsFor({ type: "setVectorMemberOpacity", opacities: { a: 0.5 } })).toBe(1)
    })
    test("convertPathToMask", () => {
        expect(sendsFor({ type: "convertPathToMask", pathId: "a", groupId: "g1", maskId: "k1", mode: "add" })).toBe(1)
    })
    test("releaseMaskToPath", () => {
        const graph = (g: Graph): Graph => applyGraphAction(g, { type: "convertPathToMask", pathId: "a", groupId: "g1", maskId: "k1", mode: "add" })
        expect(sendsFor({ type: "releaseMaskToPath", groupId: "g1", maskId: "k1", pathId: "a" }, graph)).toBe(1)
    })
    test("hideLockVectorItems (the hide and lock keys): the raster and the Frame's keyed eye", () => {
        expect(sendsFor({ type: "hideLockVectorItems", items: [{ kind: "group", id: "g1" }], visible: false })).toBe(1)
        // A member's eye in a Keyframes Frame writes a key (#1009).
        const animated = (g: Graph): Graph => ({ ...g, nodes: g.nodes.map(n => ({ ...n, params: { ...n.params, keyframes: { playhead: 0, tracks: {} } satisfies FrameKeyframes } })) })
        expect(sendsFor({ type: "hideLockVectorItems", items: [{ kind: "path", id: "a" }], visible: false }, animated, "keyframes")).toBe(1)
    })
    test("moveVectorItemsToFrames (a drop into another Frame)", () => {
        expect(sendsFor({ type: "moveVectorItemsToFrames", items: [{ kind: "path", id: "a", frameId: null }] })).toBe(1)
    })
    test("removeFrameMembers (a cut, #1008)", () => {
        expect(sendsFor({ type: "removeFrameMembers", ids: ["a"] })).toBe(1)
    })
    test("pasteFrameMembers (a paste, #1008)", () => {
        const source: Graph = { nodes: [frameNode], connections: [], annotations: { strokes: [], paths: [square("a", 120, 0)], groups: [{ id: "g1", frameId: "vf1", order: 0, name: "G" }] } }
        const clip = clipMembers(source, ["a"])!
        expect(sendsFor({ type: "pasteFrameMembers", clip, newIds: { a: "a2" }, frameId: "vf1" })).toBe(1)
    })
    test("setVectorMemberSizes (W and H)", () => {
        expect(sendsFor({ type: "setVectorMemberSizes", writes: [{ kind: "path", id: "a", anchors: square("a", 120, 0).anchors.map(p => ({ ...p, x: p.x * 2 })) }] })).toBe(1)
    })
    test("setVectorMasks", () => {
        expect(sendsFor({ type: "setVectorMasks", groupId: "g1", masks: [] })).toBe(1)
    })
})
