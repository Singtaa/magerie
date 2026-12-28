// A layer dragged out of the Layers panel comes out as it was (#972).
//
// The drop makes a new Image node and clones the layer's painted texture into
// its Layer 1 (clonePaintedTextures, as paste does). An empty layer has no
// texture to clone, and a new Image node's Layer 1 starts white (the
// bottom-layer bootstrap), so an empty layer came out solid white: in a
// ripple flow, a mask that warps everything.
//
// The real board drag hands its actions to the App's own clone handler
// (useGraphPipelineSync), then the Image executor runs on the new node.

import React, { useEffect, useRef } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, getRect, settle, click, drag } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { View } from "magerie-react"
import { usePipeline, toExecutableNodes, isGPUAvailable } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import type { UseGraphPipelineSyncResult } from "../src/app"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import { createDefaultLayer } from "../src/nodes"
import type { Layer } from "../src/nodes/io/image/layers"
import type { DocumentHandle } from "../src/document"

const W = 64
const H = 48

interface Api { sync: UseGraphPipelineSyncResult; pipe: ReturnType<typeof usePipeline> }

function Harness({ initial, onReady }: { initial: Graph; onReady: (api: Api) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const graphRef = useRef<Graph>(initial)
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef }))
    dispatchGraphActionRef.current = sync.handleAction
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        sync.setPipelineGraph(toExecutableNodes(initial.nodes), initial.connections)
        onReady({ sync, pipe })
    })
    return <View testID="layer-drag-out-pixels-harness" style={{ width: 4, height: 4 }} />
}

const layersOf = (n: GraphNode) => ((n.params as { layers?: Layer[] } | undefined)?.layers ?? [])
const hasRect = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }

/** A source Image node with Layer 1 and a second layer, "Mask". */
function sourceNode(): GraphNode {
    const node = createGraphNode({ type: "image", id: "src", x: 200, y: 60, params: { canvasWidth: W, canvasHeight: H } })
    node.width = 240
    node.height = 180
    const params = node.params as { layers: Layer[] }
    params.layers = [...params.layers, { ...createDefaultLayer("Mask") }]
    return node
}

/** Drag the "Mask" thumbnail onto empty board: the actions the board emits. */
async function dragMaskOut(src: GraphNode): Promise<NodeGraphAction[]> {
    magerie.setWindowSize(1100, 900)
    const log: NodeGraphAction[] = []
    mountTestHarness(
        <NodeGraphTestWrapper initialGraph={{ nodes: [src], connections: [] }} activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }} onAction={(a) => log.push(a)} />,
    )
    flushAll()
    click("node-src")
    await settle("hasRect('node-layers-badge-src')", () => hasRect("node-layers-badge-src"))
    click("node-layers-badge-src")
    await settle("hasRect('layers-popover-src')", () => hasRect("layers-popover-src"))
    const mask = layersOf(src)[1]
    const thumb = getRect(`layer-thumb-target-${mask.id}`)
    // Down past the node and the panel, onto empty board.
    const dy = 720 - Math.round(thumb.y + thumb.height / 2)
    expect(drag(`layer-thumb-target-${mask.id}`, 0, dy, { steps: 8 })).toBe(true)
    flushAll()
    return log
}

/** Run the board's actions through the App's clone handler and the executor:
 *  the new node's Layer 1 texture, read back. */
async function dropped(src: GraphNode, log: NodeGraphAction[], maskTexture: string | null) {
    let api: Api | null = null
    mountTestHarness(<Harness initial={{ nodes: [src], connections: [] }} onReady={(a) => { api = a }} />)
    flushAll()
    const mask = layersOf(src)[1]
    if (maskTexture) api!.pipe.setNodeInstanceState("src", `paintCanvasTextureId:${mask.id}`, maskTexture)
    const added = log.filter((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode")
    const clones = log.filter(a => a.type === "clonePaintedTextures")
    // Liveness: the drop made one new Image node and asked for its clone.
    expect(`${added.map(a => a.node.type).join(",")}; ${clones.length} clone`).toBe("image; 1 clone")
    const node = added[0].node
    expect(layersOf(node).map(l => l.name)).toEqual(["Mask"])
    api!.sync.handleAction(added[0])
    for (const a of clones) api!.sync.handleAction(a)
    flushAll()
    await api!.pipe.execute(true)
    flushAll()
    const tex = api!.pipe.getNodeInstanceState<string>(node.id, `paintCanvasTextureId:${layersOf(node)[0].id}`)
    const rb = tex ? magerie.gpu!.readbackTexture(tex) : null
    return { tex, rb }
}

describeIf(isGPUAvailable(), "a layer dragged out of the Layers panel (#972)", () => {
    test("an empty layer comes out transparent everywhere, not white", async () => {
        const src = sourceNode()
        const log = await dragMaskOut(src)
        const { rb } = await dropped(src, log, null)
        expect(rb ? `${rb.width} x ${rb.height}` : "no texture").toBe(`${W} x ${H}`)
        let opaque = 0
        for (let i = 3; i < rb!.data.length; i += 4) if (rb!.data[i] !== 0) opaque++
        expect(`${opaque} of ${W * H} pixels hold ink`).toBe(`0 of ${W * H} pixels hold ink`)
    })

    test("a painted layer keeps exactly its pixels, over transparent", async () => {
        const src = sourceNode()
        const log = await dragMaskOut(src)
        // The mask's left half painted half-opaque red, its right half empty.
        const gpu = magerie.gpu!
        const clear = gpu.createBlankTexture(W, H, 0, 0, 0, 0)
        const red = gpu.createBlankTexture(W / 2, H, 1, 0, 0, 0.5)
        gpu.blendTexturesRegion(clear, clear, red, 0, 1, 0, 0, W / 2, H)
        gpu.releaseTexture(red)
        const want = gpu.readbackTexture(clear)!
        // Liveness: the plant really holds ink on the left, none on the right.
        expect(`${want.data[3]} ${want.data[(W - 1) * 4 + 3]}`).toBe(`${want.data[3] > 0 ? want.data[3] : "ink"} 0`)
        const { tex, rb } = await dropped(src, log, clear)
        expect(tex !== clear ? "its own copy" : "the source's texture").toBe("its own copy")
        let off = 0
        for (let i = 0; i < want.data.length; i++) if (rb!.data[i] !== want.data[i]) off++
        expect(`${off} bytes differ`).toBe("0 bytes differ")
    })
})
