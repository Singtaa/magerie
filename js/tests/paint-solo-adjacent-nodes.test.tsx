// Dab routing on grid-adjacent image nodes (#503 P0-B).
//
// Two non-overlapping image nodes side by side is the layout where the solo
// fast path now engages (the old bounding-circle pre-check called any
// grid-adjacent pair "overlapping", so the per-dab walk ran for the whole
// stroke). The fast path's contract is OUTPUT-IDENTICAL routing: ink lands
// on exactly the node under the stroke, both for center strokes (fast path)
// and near-edge strokes (walk fallback, dab center within one radius of the
// node edge). This pins that contract via the per-node commit callbacks.

import React, { useCallback, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, click, getElement } from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph, createGraphNode, NODE_WIDTH } from "../src/node-graph"
import type { Graph, NodeGraphAction, ToolMode } from "../src/node-graph"
import { paintStroke, paintStrokeOnNode } from "./node-graph-utils"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"

const emptyRegistry = new CommandRegistry<{}>()

interface HarnessApi {
    strokes: string[]
    registered: string[]
}

function buildGraph(): { graph: Graph; aId: string; bId: string } {
    const a = createGraphNode({ type: "image", x: 120, y: 220, id: "solo-a" })
    const w = a.width ?? NODE_WIDTH
    // 100px gap: rects don't overlap, but the old bounding-circle test
    // declared them overlapping (r1 + r2 > center distance).
    const b = createGraphNode({ type: "image", x: 120 + w + 100, y: 220, id: "solo-b" })
    return { graph: { nodes: [a, b], connections: [] }, aId: a.id, bId: b.id }
}

function Harness({ api, graph }: { api: HarnessApi; graph: Graph }) {
    const [tool, setTool] = useState<ToolMode>("select")
    const graphRef = useRef(graph)
    const handleAction = useCallback((_action: NodeGraphAction) => {}, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 800 }}>
                        <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}>
                            <View style={{ width: 1, height: 1 }} />
                        </Pressable>
                        <View style={{ flex: 1 }}>
                            <NodeGraph
                                initialGraph={graphRef.current}
                                toolMode={tool}
                                onAction={handleAction}
                                onPaintStroke={(nodeId) => { api.strokes.push(nodeId) }}
                                onRegisterPaintCanvas={(nodeId) => { api.registered.push(nodeId) }}
                            />
                        </View>
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

/** Let the pointer-up commit path (incl. its setTimeout(0) callbacks) drain. */
async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        flushAll()
        advanceFrames(2)
        await new Promise(r => setTimeout(r, 20))
    }
    flushAll()
}

describe("dab routing on grid-adjacent image nodes (#503 P0-B)", () => {
    test("center stroke routes to the painted node only", async () => {
        const api: HarnessApi = { strokes: [], registered: [] }
        const { graph, aId, bId } = buildGraph()
        mountTestHarness(<Harness api={api} graph={graph} />)
        flushAll()
        click("set-tool-brush")
        flushAll()

        paintStrokeOnNode(aId, 40, 0)
        await settle()

        expect(api.strokes.includes(aId)).toBe(true)
        expect(api.strokes.includes(bId)).toBe(false)
        expect(api.registered.includes(bId)).toBe(false)
    })

    test("near-edge stroke (walk fallback) still routes to the painted node only", async () => {
        const api: HarnessApi = { strokes: [], registered: [] }
        const { graph, aId, bId } = buildGraph()
        mountTestHarness(<Harness api={api} graph={graph} />)
        flushAll()
        click("set-tool-brush")
        flushAll()

        // Stroke hugging A's right (B-facing) edge: dab centers stay inside
        // A but within one brush radius of the edge, so the solo inset check
        // fails and every dab takes the exact walk. The 100px gap keeps the
        // dabs off B.
        const aEl = getElement(`node-${aId}`)
        if (!aEl) throw new Error(`node-${aId} not found`)
        const aRect = aEl.getScreenRect()
        const edgeX = aRect.x + aRect.width - 6
        const midY = aRect.y + aRect.height / 2
        paintStroke(edgeX, midY - 20, edgeX, midY + 20)
        await settle()

        expect(api.strokes.includes(aId)).toBe(true)
        expect(api.strokes.includes(bId)).toBe(false)

        // And the symmetric stroke on B routes to B without touching A again.
        const before = api.strokes.filter(id => id === aId).length
        paintStrokeOnNode(bId, 40, 0)
        await settle()
        expect(api.strokes.includes(bId)).toBe(true)
        expect(api.strokes.filter(id => id === aId).length).toBe(before)
    })
})
